// ESLint 门禁：只查未定义标识符与未使用变量（防 escHtml 类未导入点击抛错回归）
// 风格类规则不在此列，避免与既有代码风格冲突产生噪音
import globals from 'globals';

export default [
  {
    files: ['src/js/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.browser,
        // bridge.js 有意挂到 globalThis 的平台探针
        hasTauri: 'readonly',
        hasAndroid: 'readonly',
      },
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['error', {
        args: 'none',
        caughtErrors: 'none',
        ignoreRestSiblings: true,
        varsIgnorePattern: '^_',
      }],
    },
  },
];
