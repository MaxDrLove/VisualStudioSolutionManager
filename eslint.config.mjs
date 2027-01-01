// ESLint configuration (npm run lint): the TypeScript sources of the extension, the scripts of its windows (browser
// scripts loaded after media/webview/window.js, which defines `ui`), and the Node.js scripts and tests of the repository.
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig([
  globalIgnores(['out/', 'core/', '.vscode-test/', '.net install tool/']),
  {
    files: ['src/**/*.ts'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    // Windows are declared before the callbacks of Window.open that use them, and assigned by it.
    rules: { 'prefer-const': ['error', { ignoreReadBeforeAssign: true }] }
  },
  {
    files: ['media/webview/**/*.js'],
    extends: [js.configs.recommended],
    languageOptions: { sourceType: 'script', globals: { ...globals.browser, acquireVsCodeApi: 'readonly', ui: 'readonly' } }
  },
  {
    files: ['scripts/**/*.js', 'test/**/*.js'],
    extends: [js.configs.recommended],
    languageOptions: { sourceType: 'commonjs', globals: globals.node },
    rules: {
      // Tests match the exact indentation of the files written, and leave out properties with rest siblings.
      'no-regex-spaces': 'off',
      'no-unused-vars': ['error', { ignoreRestSiblings: true }]
    }
  }
]);
