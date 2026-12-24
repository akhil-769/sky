/**
 * app.json, plus what differs per release build (nothing here is committed):
 * - SKY_GOOGLE_SERVICES_FILE: the Firebase app config for Android push. It identifies a
 *   Firebase project (not a secret key, but specific to whoever runs SKY). Without it
 *   the app builds and works; it just can't get an FCM token, and the Notifications
 *   screen says so.
 * - SKY_VERSION_CODE: Android's versionCode. Google Play refuses an upload whose code
 *   isn't higher than the last one, so release builds set it (CI: the run number).
 */
const fs = require('fs');

module.exports = ({ config }) => {
  const file = process.env.SKY_GOOGLE_SERVICES_FILE;
  if (file && fs.existsSync(file)) {
    config.android = { ...config.android, googleServicesFile: file };
  }
  const code = Number(process.env.SKY_VERSION_CODE);
  if (process.env.SKY_VERSION_CODE !== undefined) {
    if (!Number.isInteger(code) || code < 1 || code > 2_100_000_000) throw new Error(`SKY_VERSION_CODE must be a positive integer, got ${process.env.SKY_VERSION_CODE}`);
    config.android = { ...config.android, versionCode: code };
  }
  return config;
};
