const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const withQaEndpoint = require('./withQaEndpoint');

const manifest = () => ({ manifest: { $: {}, application: [{ $: { 'android:name': '.MainApplication' } }] } });

async function apply(endpoint) {
  const plugin = withQaEndpoint({}, { endpoint });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-endpoint-'));
  try {
    const { modResults } = await plugin.mods.android.manifest({ modResults: manifest() });
    await plugin.mods.android.dangerous({ modRequest: { platformProjectRoot: root } });
    const xml = fs.readFileSync(path.join(root, 'app/src/main/res/xml/avoid_qa_network_security.xml'), 'utf8');
    return { application: modResults.manifest.application[0], xml };
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('the QA manifest names the mock origin and permits cleartext only to the emulator host alias', async () => {
  const { application, xml } = await apply('http://10.0.2.2:8787');
  assert.deepEqual(application['meta-data'], [{ $: { 'android:name': withQaEndpoint.META_DATA, 'android:value': 'http://10.0.2.2:8787' } }]);
  assert.equal(application.$['android:networkSecurityConfig'], '@xml/avoid_qa_network_security');
  assert.match(xml, /<base-config cleartextTrafficPermitted="false" \/>/);
  assert.deepEqual([...xml.matchAll(/<domain[^>]*>([^<]*)<\/domain>/g)].map(match => match[1]), ['10.0.2.2']);
  assert.equal(xml.match(/cleartextTrafficPermitted="true"/g)?.length, 1);
});

test('an https QA origin adds no cleartext exception', async () => {
  const { xml } = await apply('https://qa.example.org');
  assert.doesNotMatch(xml, /cleartextTrafficPermitted="true"/);
});

test('cleartext to any other host, paths and missing endpoints are refused', () => {
  for (const endpoint of [undefined, 'http://192.168.1.10:8787', 'http://10.0.2.2:8787/mock', 'ftp://10.0.2.2', 'http://10.0.2.2.example.org']) {
    assert.throws(() => withQaEndpoint({}, { endpoint }), /withQaEndpoint/);
  }
});
