import js from '@eslint/js';
import globals from 'globals';

export default [
  // test/fixtures/review3 to review8 hold the round 3 to 8 reviewers' apps, kept as they wrote them.
  { ignores: ['node_modules/', 'coverage/', '**/.screensweep/', 'screensweep-demo/', 'test/fixtures/review3/', 'test/fixtures/review4/', 'test/fixtures/review5/', 'test/fixtures/review6/', 'test/fixtures/review7/', 'test/fixtures/review8/'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: { ...globals.node } },
    rules: { 'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }] },
  },
  {
    // Runs inside the browser page.
    files: ['src/inpage.js', 'examples/demo-app/**/*.js', 'test/fixtures/**/*.js'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ['examples/demo-app/**/*.js'],
    languageOptions: { sourceType: 'script' },
  },
];
