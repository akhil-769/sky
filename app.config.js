/**
 * app.json, plus the Firebase app config for Android push when one is given.
 *
 * google-services.json identifies a Firebase project (not a secret key, but specific
 * to whoever runs SKY), so it is never committed: point SKY_GOOGLE_SERVICES_FILE at
 * it when building. Without it the app builds and works; it just can't get an FCM
 * token, and the Notifications screen says so.
 */
const fs = require('fs');

module.exports = ({ config }) => {
  const file = process.env.SKY_GOOGLE_SERVICES_FILE;
  if (file && fs.existsSync(file)) {
    config.android = { ...config.android, googleServicesFile: file };
  }
  return config;
};
