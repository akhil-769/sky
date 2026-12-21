/* global __dirname */
// Jest can't follow libsignal's `node-gyp-build(import.meta.dirname)` lookup, so
// tests load Signal's own prebuilt addon for this platform directly.
const path = require('path');
module.exports = function load() {
  return require(path.join(__dirname, '..', 'node_modules', '@signalapp', 'libsignal-client', 'prebuilds',
    `${process.platform}-${process.arch}`, '@signalapp+libsignal-client.node'));
};
