import test from 'node:test';
import assert from 'node:assert/strict';
import { providerNotices } from '../../services/notices';
import { TRANSITOUS_PRIVACY_URL, TRANSITOUS_SOURCES_URL } from '../../services/transitous';
import { meta as osm } from '../../data/osm-manifest.json';
import { openStreetMapUrl } from '../places/place-sharing';
import { GEO_HANDOFF_FAILURE, geoUri, LINK_FAILURE, openExternalLink, openInOtherApp } from './external-link';

async function attempt(url: string, open: (url: string) => Promise<unknown> = async () => {}) {
  const opened: string[] = []; const reported: string[] = [];
  await openExternalLink(url, async target => { opened.push(target); return open(target); }, message => reported.push(message));
  return { opened, reported };
}

test('web and telephone links open without feedback', async () => {
  assert.deepEqual(await attempt('https://www.openstreetmap.org/'), { opened: ['https://www.openstreetmap.org/'], reported: [] });
  assert.deepEqual(await attempt('tel:+390113358869'), { opened: ['tel:+390113358869'], reported: [] });
});

test('provider attribution, licence, timetable download and map links pass through unchanged', async () => {
  const place = { name: 'Fermata', coordinate: { latitude: 45.07, longitude: 7.68 } };
  for (const url of [...providerNotices().map(item => item.url), osm.licenceUrl, TRANSITOUS_PRIVACY_URL, TRANSITOUS_SOURCES_URL, openStreetMapUrl(place)]) {
    assert.deepEqual(await attempt(url), { opened: [url], reported: [] });
  }
});

test('the OSM data offer links to the build revision and cannot accept a path or a short ID', async () => {
  const revision = '0123456789abcdef'.repeat(2) + 'fedcba98';
  const notice = (value?: unknown) => providerNotices(value).find(item => item.name === 'Dati OpenStreetMap')!;
  const url = (ref: string) => `https://github.com/avoid-quest/maps/blob/${ref}/docs/development/osm-places.md`;
  const release = notice(revision);
  assert.equal(release.url, url(revision));
  assert.deepEqual(await attempt(release.url), { opened: [release.url], reported: [] });
  assert.match(release.text, /ODbL 1.0/);
  assert.doesNotMatch(release.text, /sviluppo/);
  for (const input of [undefined, null, [], 'development', '0123456', revision + '/other', 'x'.repeat(40)]) {
    assert.equal(notice(input).url, url('main'));
    assert.match(notice(input).text, /sviluppo/);
  }
});

test('the external handler gets a single dialable number or a cleaned address', async () => {
  for (const [url, expected] of [
    ['TEL:+39 (011) 123-4567', 'tel:+390111234567'],
    ['tel:011/123 4567', 'tel:0111234567'],
    ['tel:0039 333 123 4567', 'tel:+393331234567'],
    ['tel:390111234567', 'tel:+390111234567'],
    ['example.it:8443/menu?utm_medium=listing&lang=it#oggi', 'https://example.it:8443/menu?lang=it#oggi'],
    ['HTTP://example.it:8080', 'http://example.it:8080'],
  ] as const) {
    assert.deepEqual(await attempt(url), { opened: [expected], reported: [] }, url);
  }
});

test('invalid web and dial actions never reach the operating system', async () => {
  for (const url of [
    'https:', 'https:example.org', 'https:///menu', 'https://good.it@elsewhere.org', 'https://good.it:0',
    'https://example.it/a%0d%0ab', 'http://bad..it', 'https://example.it:70000', 'https://example.it\\@other.it',
    'tel:', 'tel:112', 'tel:*21*123#', 'tel:0111234567;ext=45', 'tel:0111234567,20', 'tel:0111234567?message=test',
    'tel:tel:0111234567', 'tel:0111234567%23', 'tel:0111234567/0112345678', 'tel:0111234567\n', 'tel:115555432',
    'tel:+390110000000', 'tel:+000123456', 'tel:+3901123456789012345', 'tel:https://example.it',
  ]) {
    assert.deepEqual(await attempt(url), { opened: [], reported: [LINK_FAILURE] }, url);
  }
});

test('unsupported or failing links are reported instead of ignored', async () => {
  assert.deepEqual(await attempt('not a host'), { opened: [], reported: [LINK_FAILURE] });
  assert.deepEqual(await attempt('javascript:alert(1)'), { opened: [], reported: [LINK_FAILURE] });
  assert.deepEqual(await attempt('https://example.it', async () => { throw new Error('no handler'); }), { opened: ['https://example.it'], reported: [LINK_FAILURE] });
});

test('scheme-less place websites open over https', async () => {
  assert.deepEqual(await attempt('www.example.it'), { opened: ['https://www.example.it'], reported: [] });
  assert.deepEqual(await attempt('ficeriafllisalvioni.website/'), { opened: ['https://ficeriafllisalvioni.website/'], reported: [] });
  assert.deepEqual(await attempt(' example.it/menu?x=1 '), { opened: ['https://example.it/menu?x=1'], reported: [] });
  assert.deepEqual(await attempt('mailto:a@example.it'), { opened: [], reported: [LINK_FAILURE] }, 'explicit non-web schemes stay rejected');
});

test('another app receives a geo: URI with coordinates and the Organic Maps label form', async () => {
  const place = { name: 'Eataly Lingotto', coordinate: { latitude: 45.03535, longitude: 7.667453 } };
  assert.equal(geoUri(place), 'geo:45.035350,7.667453?q=45.035350,7.667453(Eataly%20Lingotto)');
  assert.equal(geoUri({ ...place, name: 'Caffè (Piazza) & Co' }), 'geo:45.035350,7.667453?q=45.035350,7.667453(Caff%C3%A8%20Piazza%20%26%20Co)');
  assert.equal(geoUri({ ...place, name: ' ' }), 'geo:45.035350,7.667453?q=45.035350,7.667453');
  const opened: string[] = []; const reported: string[] = [];
  await openInOtherApp(place, async url => { opened.push(url); }, message => reported.push(message));
  await openInOtherApp(place, async () => { throw new Error('No Activity found'); }, message => reported.push(message));
  assert.deepEqual(opened, [geoUri(place)]);
  assert.deepEqual(reported, [GEO_HANDOFF_FAILURE]);
});
