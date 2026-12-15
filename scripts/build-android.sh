#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/toolchain-env.sh
# --qa: a separately packaged QA build whose online providers are the local mock (tests/android-qa).
QA=0
if [[ "${1:-}" == "--qa" ]]; then QA=1; shift; fi
if [[ $# -gt 0 ]]; then echo "Usage: scripts/build-android.sh [--qa]" >&2; exit 2; fi
if [[ "$QA" == 1 ]]; then
  export AVOID_MAPS_QA_ENDPOINT="${AVOID_MAPS_QA_ENDPOINT:-http://10.0.2.2:8787}"
  export AVOID_MAPS_ARCH="${AVOID_MAPS_ARCH:-x86_64}"
else
  # A release never inherits a QA endpoint or the guidance trace from the calling shell.
  unset AVOID_MAPS_QA_ENDPOINT AVOID_MAPS_GUIDANCE_TRACE
fi
export AVOID_MAPS_VARIANT=production
export AVOID_MAPS_SIGNING_PROPERTIES="${AVOID_MAPS_SIGNING_PROPERTIES:-$HOME/.local/share/avoid-maps/signing/release.properties}"
if [[ ! -f "$AVOID_MAPS_SIGNING_PROPERTIES" ]]; then
  echo "Missing local release signing configuration. See docs/development/android.md." >&2
  exit 1
fi
export EXPO_NO_TELEMETRY=1
export AVOID_MAPS_BUILD_REVISION=development
if git diff --quiet && git diff --cached --quiet && [[ -z "$(git ls-files --others --exclude-standard)" ]]; then
  AVOID_MAPS_BUILD_REVISION="$(git rev-parse HEAD)"
  export AVOID_MAPS_BUILD_REVISION
fi
node node_modules/expo/bin/cli prebuild --clean --platform android --no-install
NATIVE_PATH_INIT="$(mktemp "${TMPDIR:-/tmp}/maps-native-paths.XXXXXX.gradle")"
trap 'rm -f "$NATIVE_PATH_INIT"' EXIT
cat > "$NATIVE_PATH_INIT" <<'GRADLE'
gradle.beforeProject { project ->
    project.plugins.withId('com.android.application') {
        project.extensions.getByName('androidComponents').finalizeDsl { android ->
            def prefixes = [project.rootDir.parentFile.canonicalPath,
                            gradle.gradleUserHomeDir.canonicalPath,
                            System.getProperty('user.home')].unique()
            if (prefixes.any { it == null || it.isEmpty() || (it =~ /[\x00-\x1f\x7f;=]/).find() }) {
                throw new GradleException('Native path mapping requires build paths without control characters, semicolons or equals signs.')
            }
            def mappings = prefixes.collect { prefix ->
                // CMake passes these flags through Ninja and then a POSIX shell.
                // Quote the whole argument, escape shell metacharacters and double Ninja dollars.
                def escaped = prefix.replace('\\', '\\\\').replace('"', '\\"')
                                    .replace('$', '\\$$').replace('`', '\\`')
                '"-ffile-prefix-map=' + escaped + '=."'
            }
            android.defaultConfig.externalNativeBuild.cmake.cFlags(*mappings)
            android.defaultConfig.externalNativeBuild.cmake.cppFlags(*mappings)
        }
    }
}
GRADLE
(cd android && ./gradlew assembleRelease -PreactNativeArchitectures="${AVOID_MAPS_ARCH:-arm64-v8a}" --init-script "$NATIVE_PATH_INIT" --no-daemon --max-workers=4)
mkdir -p artifacts
APK_PATH="artifacts/avoid-maps.apk"
if [[ "${AVOID_MAPS_ARCH:-arm64-v8a}" != "arm64-v8a" ]]; then APK_PATH="artifacts/avoid-maps-${AVOID_MAPS_ARCH}.apk"; fi
if [[ "$QA" == 1 ]]; then APK_PATH="artifacts/avoid-maps-qa-${AVOID_MAPS_ARCH:-arm64-v8a}.apk"; fi
cp android/app/build/outputs/apk/release/app-release.apk "$APK_PATH"
(cd artifacts && sha256sum "$(basename "$APK_PATH")") > "$APK_PATH.sha256"
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --verbose --print-certs "$APK_PATH"
"$ANDROID_HOME/build-tools/36.0.0/zipalign" -c -P 16 -v 4 "$APK_PATH" | tail -1
