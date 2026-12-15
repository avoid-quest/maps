const { getDefaultConfig } = require('expo/metro-config');
const { withNativeWind } = require('nativewind/metro');
const config = getDefaultConfig(__dirname);
// Gradle replaces these directories during native builds. Watching them can
// crash Metro with ENOENT and they contain no JavaScript source.
config.resolver.blockList = [
  ...[config.resolver.blockList ?? []].flat(),
  // Private test runs and local working notes are never app sources.
  /[/\\]\.local[/\\]/,
  /[/\\]android[/\\](?:app[/\\])?(?:build|\.gradle|\.cxx)(?:[/\\]|$)/,
];
// The bundled GTT timetable ships as a file asset (read once for import), not as a JS module.
config.resolver.assetExts = [...config.resolver.assetExts, 'gttpkg'];
// NativeWind compiles rem as 14 px on native by default, which made text-base 14 sp and h-12 42 dp.
// 16 keeps the 16 sp body and 48 dp targets the classes describe, as on web.
module.exports = withNativeWind(config, { input: './global.css', inlineRem: 16 });
