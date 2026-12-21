/**
 * Build settings for SKY's Signal module (ADR-017).
 *
 * Android: Signal's AAR ships a second, test-only native library
 * (libsignal_jni_testing.so, about 80 MB per ABI). Signal's own app drops it,
 * and so do we. It also needs core library desugaring, which is switched on here.
 *
 * iOS (UNTESTED, no macOS in SKY's CI yet): LibSignalClient is not on the
 * CocoaPods trunk, so the Podfile takes it from Signal's repository at the
 * pinned tag. Its build downloads Signal's prebuilt FFI library and checks it
 * against LIBSIGNAL_FFI_PREBUILD_CHECKSUM, which must be set in the build
 * environment (the value is published with each libsignal release).
 */
const { withAppBuildGradle, withPodfile } = require('expo/config-plugins');

const LIBSIGNAL_TAG = 'v0.86.5';
const DESUGAR = '2.1.5';
const MARK = '// sky-signal: drop libsignal test library';

function withAndroid(config) {
  return withAppBuildGradle(config, (c) => {
    if (!c.modResults.contents.includes(MARK)) {
      c.modResults.contents = c.modResults.contents.replace(
        /\nandroid\s*\{/,
        `\nandroid {\n    ${MARK}\n    packaging { jniLibs { excludes += ['**/libsignal_jni_testing.so'] } }\n    compileOptions { coreLibraryDesugaringEnabled true }`,
      );
      if (!c.modResults.contents.includes(MARK)) throw new Error('sky-signal: could not find the android block in app/build.gradle');
      // libsignal's AAR requires Java library desugaring (java.time etc. on older Android).
      c.modResults.contents = c.modResults.contents.replace(
        /\ndependencies\s*\{/,
        `\ndependencies {\n    coreLibraryDesugaring 'com.android.tools:desugar_jdk_libs:${DESUGAR}'`,
      );
      if (!c.modResults.contents.includes('coreLibraryDesugaring')) throw new Error('sky-signal: could not find the dependencies block in app/build.gradle');
    }
    return c;
  });
}

function withIos(config) {
  return withPodfile(config, (c) => {
    const line = `  pod 'LibSignalClient', git: 'https://github.com/signalapp/libsignal.git', tag: '${LIBSIGNAL_TAG}'`;
    if (!c.modResults.contents.includes("pod 'LibSignalClient'")) {
      c.modResults.contents = c.modResults.contents.replace(/(\n\s*use_expo_modules!\s*\n)/, `$1${line}\n`);
      if (!c.modResults.contents.includes("pod 'LibSignalClient'")) throw new Error('sky-signal: could not find use_expo_modules! in the Podfile');
    }
    return c;
  });
}

module.exports = (config) => withIos(withAndroid(config));
