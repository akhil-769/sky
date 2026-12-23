/**
 * Release invariants (spec §25.5, §27, §33): properties of the build that must never
 * regress, checked from config and source. Device behaviour (pinning on the wire,
 * permission dialogs) is in docs/security/VERIFICATION.md as device tests.
 */
import fs from 'fs';
import path from 'path';

const root = path.join(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const appJson = JSON.parse(read('app.json')).expo;
const pkg = JSON.parse(read('package.json'));
const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}
const src = sources('src');

describe('backups and storage', () => {
  it('Android backups are off', () => {
    expect(appJson.android.allowBackup).toBe(false);
  });
});

describe('release build', () => {
  it('R8 shrinks and obfuscates release builds; cleartext is off', () => {
    const bp = appJson.plugins.find((p: unknown) => Array.isArray(p) && p[0] === 'expo-build-properties')?.[1];
    expect(bp?.android).toMatchObject({ enableMinifyInReleaseBuilds: true, enableShrinkResourcesInReleaseBuilds: true, usesCleartextTraffic: false, networkInspector: false });
  });

  it('runs only on Android 10+ (API 29), which still gets security updates longer and has TLS 1.3 and file-based encryption', () => {
    const bp = appJson.plugins.find((p: unknown) => Array.isArray(p) && p[0] === 'expo-build-properties')?.[1];
    expect(bp?.android?.minSdkVersion).toBeGreaterThanOrEqual(29);
  });

  it('JNI classes keep their names under R8', () => {
    expect(read('modules/sky-mls/android/proguard-rules.pro')).toContain('-keep class expo.modules.skymls.SkyMlsNative');
    expect(read('modules/sky-signal/android/proguard-rules.pro')).toContain('-keep class org.signal.libsignal.**');
    for (const m of ['sky-mls', 'sky-signal']) expect(read(`modules/${m}/android/build.gradle`)).toContain('consumerProguardFiles "proguard-rules.pro"');
  });
});

describe('updates', () => {
  it('over-the-air updates are off and the library is absent, so no unsigned code can arrive', () => {
    expect(appJson.updates?.enabled).toBe(false);
    expect(deps).not.toContain('expo-updates');
  });
});

describe('no tracking, no web content', () => {
  it('no analytics, crash-reporting or ad SDKs', () => {
    const banned = /sentry|bugsnag|crashlytics|analytics|amplitude|segment|mixpanel|appsflyer|adjust|firebase|admob|facebook|datadog|newrelic|instabug/i;
    expect(deps.filter((d) => banned.test(d))).toEqual([]);
  });

  it('no WebViews', () => {
    expect(deps).not.toContain('react-native-webview');
    expect(src.filter((f) => /from 'react-native-webview'/.test(read(f)))).toEqual([]);
  });
});

describe('permissions', () => {
  it('Android asks for nothing at install beyond vibration, and blocks location, contacts and storage', () => {
    expect(appJson.android.permissions).toEqual(['VIBRATE']);
    for (const p of ['READ_CONTACTS', 'ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'READ_EXTERNAL_STORAGE', 'READ_MEDIA_IMAGES', 'RECEIVE_BOOT_COMPLETED']) {
      expect(appJson.android.blockedPermissions).toContain(`android.permission.${p}`);
    }
  });

  it('no background recording or playback; no photo-library permission', () => {
    const plugin = (name: string) => appJson.plugins.find((p: unknown) => Array.isArray(p) && p[0] === name)?.[1];
    expect(plugin('expo-audio')).toMatchObject({ enableBackgroundRecording: false, enableBackgroundPlayback: false });
    expect(plugin('expo-camera')).toMatchObject({ microphonePermission: false, recordAudioAndroid: false });
    expect(plugin('expo-image-picker')).toMatchObject({ photosPermission: false });
  });

  it('system permission prompts come only from the screens behind an explanation, never on load', () => {
    const asks = /requestPermission\(\)|requestPerm\(\)|request\w*PermissionsAsync\(/;
    const callers = src.filter((f) => asks.test(read(f))).sort();
    expect(callers).toEqual([
      'src/app/(app)/camera/[id].tsx',
      'src/app/(app)/devices.tsx',
      'src/app/(app)/safety/[name].tsx',
      'src/app/(app)/scan.tsx',
      'src/app/(app)/selfie.tsx',
      'src/features/media/VoiceRecorder.tsx',
      'src/features/push/push.ts',
    ]);
    // Never inside an effect (that would prompt when a screen opens, not on a tap),
    // except VoiceRecorder, which is mounted only after the chat's explanation sheet.
    for (const f of callers.filter((c) => c !== 'src/features/media/VoiceRecorder.tsx')) {
      const effects = read(f).match(/useEffect\(\(\) => \{[\s\S]*?\}, \[[^\]]*\]\)/g) ?? [];
      for (const e of effects) expect([f, asks.test(e)]).toEqual([f, false]);
    }
  });

  it('the voice recorder mounts only after SKY explains the microphone', () => {
    const chat = read('src/app/(app)/chat/[id].tsx');
    const start = chat.indexOf('const startVoice = async');
    const end = chat.indexOf('const attach =', start);
    expect(start).toBeGreaterThan(0);
    const body = chat.slice(start, end);
    expect(body).toContain('getRecordingPermissionsAsync');
    expect(body).toMatch(/Your phone will ask next/);
    // setRecording(true) (which mounts the recorder) appears only inside startVoice.
    expect(chat.split('setRecording(true)').length - 1).toBe(body.split('setRecording(true)').length - 1);
  });
});

describe('transport', () => {
  it('certificate pinning is configured by our plugin, with a backup pin', () => {
    expect(appJson.plugins).toContain('./plugins/withCertPinning.js');
    const plugin = read('plugins/withCertPinning.js');
    // Two pins at least (one a backup), enforced when the plugin runs; cleartext refused.
    expect(plugin).toContain("pins.length < 2");
    expect(plugin).toMatch(/cleartextTrafficPermitted="false"/);
  });
});
