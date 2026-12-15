const fs = require('node:fs');
const path = require('node:path');
const { AndroidConfig, withAndroidManifest, withDangerousMod } = require('expo/config-plugins');

/** Read by RoadRequestCoordinator.kt; absent from release manifests. */
const META_DATA = 'quest.avoid.maps.QA_ENDPOINT';
const CONFIG_NAME = 'avoid_qa_network_security';

/** Cleartext only to the emulator's host alias, and only when the QA endpoint uses it. */
function networkSecurityConfig(endpoint) {
  const cleartext = new URL(endpoint).protocol === 'http:';
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- QA builds only (plugins/withQaEndpoint.js). -->
<network-security-config>
  <base-config cleartextTrafficPermitted="false" />
${cleartext ? `  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">10.0.2.2</domain>
  </domain-config>
` : ''}</network-security-config>
`;
}

/**
 * QA builds only (app.config.ts adds this plugin when AVOID_MAPS_QA_ENDPOINT is set): exposes the
 * mock origin to the native road-routing module and permits cleartext HTTP to 10.0.2.2 alone.
 */
module.exports = function withQaEndpoint(config, { endpoint } = {}) {
  const url = typeof endpoint === 'string' ? new URL(endpoint) : undefined;
  if (!url || url.origin !== endpoint || (url.protocol === 'http:' && url.hostname !== '10.0.2.2') || !['http:', 'https:'].includes(url.protocol)) {
    throw new Error('withQaEndpoint needs an http://10.0.2.2:<port> or https origin.');
  }
  config = withAndroidManifest(config, (mod) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(application, META_DATA, endpoint);
    application.$['android:networkSecurityConfig'] = `@xml/${CONFIG_NAME}`;
    return mod;
  });
  return withDangerousMod(config, ['android', async (mod) => {
    const directory = path.join(mod.modRequest.platformProjectRoot, 'app/src/main/res/xml');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, `${CONFIG_NAME}.xml`), networkSecurityConfig(endpoint));
    return mod;
  }]);
};
module.exports.META_DATA = META_DATA;
