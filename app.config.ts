import type { ExpoConfig } from 'expo/config';

type BuildEnv = Readonly<Record<string, string | undefined>>;
/**
 * QA builds (tests/android-qa) send every online provider request to one mock origin. Cleartext is
 * limited to the emulator's host alias; release builds never set this variable (build-android.sh).
 */
export function qaEndpoint(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const base = value.replace(/\/+$/, '');
  const match = /^(https?):\/\/([^/:?#\s@]+)(:\d{1,5})?$/.exec(base);
  if (!match) throw new Error('AVOID_MAPS_QA_ENDPOINT must be an origin such as http://10.0.2.2:8787.');
  if (match[1] === 'http' && match[2] !== '10.0.2.2') throw new Error('A cleartext QA endpoint must use the emulator host alias 10.0.2.2.');
  return base;
}

export function createConfig(env: BuildEnv): ExpoConfig {
  const buildRevision = env.AVOID_MAPS_BUILD_REVISION;
  const isDevelopment = env.AVOID_MAPS_VARIANT === 'development';
  const qa = qaEndpoint(env.AVOID_MAPS_QA_ENDPOINT);
  if (qa && isDevelopment) throw new Error('AVOID_MAPS_QA_ENDPOINT applies to QA release builds, not the development variant.');
  return {
    // Lowercase, as across the avoid.quest family.
    name: isDevelopment ? 'avoid maps dev' : qa ? 'avoid maps qa' : 'avoid maps',
    ...(isDevelopment ? { scheme: 'avoid-maps-dev' } : {}),
    slug: 'avoid-maps',
    version: '0.2.0-beta.4',
    icon: './assets/brand/icon.png',
    orientation: 'portrait',
    // Android night mode follows the system; ThemeProvider applies an in-app Chiaro/Scuro override at runtime.
    userInterfaceStyle: 'automatic',
    newArchEnabled: true,
    extra: {
      diagnosticsRevision: buildRevision && /^[a-f0-9]{40}$/.test(buildRevision) ? buildRevision : 'development', ...(qa ? { qaEndpoint: qa } : {}),
      // Emulator GPS replays (tests/android-qa/gps) log guidance coordinates: QA builds that ask for it only.
      ...(qa && env.AVOID_MAPS_GUIDANCE_TRACE === '1' ? { guidanceTrace: true } : {}),
    },
    android: {
      // A QA APK can never replace an installed release: its own package, data and mock endpoints.
      package: isDevelopment ? 'quest.avoid.maps.dev' : qa ? 'quest.avoid.maps.qa' : 'quest.avoid.maps',
      // Rendered from assets/brand/mark.svg by scripts/render-brand-assets.mjs; monochrome is the Android 13+ themed icon.
      adaptiveIcon: { foregroundImage: './assets/brand/adaptive-foreground.png', monochromeImage: './assets/brand/adaptive-monochrome.png', backgroundColor: '#000000' },
      versionCode: 15,
      allowBackup: false,
      permissions: ['ACCESS_COARSE_LOCATION', 'ACCESS_FINE_LOCATION'],
      blockedPermissions: ['android.permission.RECORD_AUDIO', 'android.permission.SYSTEM_ALERT_WINDOW', 'android.permission.READ_EXTERNAL_STORAGE', 'android.permission.WRITE_EXTERNAL_STORAGE', 'android.permission.VIBRATE'],
    },
    plugins: [
      ...(isDevelopment ? [['expo-dev-client', { launchMode: 'launcher', addGeneratedScheme: false }] as [string, Record<string, unknown>]] : ['./plugins/withProductionModules']),
      ['@maplibre/maplibre-react-native', { android: { locationEngine: 'default' } }],
      ['expo-splash-screen', { image: './assets/brand/splash-icon.png', imageWidth: 200, resizeMode: 'contain', backgroundColor: '#000000', dark: { image: './assets/brand/splash-icon.png', backgroundColor: '#000000' } }],
      // Embedded at build time; Android gets XML font families so fontWeight selects the right file.
      ['expo-font', { android: { fonts: [
        { fontFamily: 'Geist', fontDefinitions: [
          { path: './assets/fonts/Geist-Regular.ttf', weight: 400 }, { path: './assets/fonts/Geist-Medium.ttf', weight: 500 },
          { path: './assets/fonts/Geist-SemiBold.ttf', weight: 600 }, { path: './assets/fonts/Geist-Bold.ttf', weight: 700 },
        ] },
        { fontFamily: 'GeistMono', fontDefinitions: [
          { path: './assets/fonts/GeistMono-Regular.ttf', weight: 400 }, { path: './assets/fonts/GeistMono-Medium.ttf', weight: 500 },
          { path: './assets/fonts/GeistMono-SemiBold.ttf', weight: 600 }, { path: './assets/fonts/GeistMono-Bold.ttf', weight: 700 },
        ] },
        { fontFamily: 'MonaSans', fontDefinitions: [
          { path: './assets/fonts/MonaSans-Bold.ttf', weight: 700 }, { path: './assets/fonts/MonaSans-ExtraBold.ttf', weight: 800 },
          { path: './assets/fonts/MonaSans-Black.ttf', weight: 900 },
        ] },
      ] } }],
      './plugins/withLocalReleaseSigning',
      './plugins/withNavigation',
      './plugins/withAndroidDisplayChanges',
      './plugins/withAndroidTaskState',
      './plugins/withDataPacks',
      ...(qa ? [['./plugins/withQaEndpoint', { endpoint: qa }] as [string, Record<string, unknown>]] : []),
    ],
    web: { bundler: 'metro', name: 'avoid maps', favicon: './assets/brand/favicon.png' },
  };
}
export default createConfig(process.env);
