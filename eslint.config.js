// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

// Jest's globals leak into the app's type-check (the tests share tsconfig), so a
// stray `pending` or `fail` in app code type-checks fine and crashes at runtime.
const TEST_GLOBALS = ['pending', 'fail', 'expect', 'jest', 'describe', 'it', 'test', 'beforeEach', 'afterEach', 'beforeAll', 'afterAll', 'spyOn'];

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['dist/*', 'server/*'],
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-globals': ['error', ...TEST_GLOBALS.map((name) => ({ name, message: 'Test-only global used in app code.' }))],
    },
  },
]);
