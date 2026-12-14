import oracles from '@tanstack/eslint-plugin-oracles';
import parser from '@typescript-eslint/parser';

export default [
  { ignores: ['**/__tests__/**', '**/__test__/**', '**/*.test.js', '**/*.min.js'] },
  oracles.configs.recommended,
  oracles.configs.production,
  {
    files: ['oracles/**/*.oracle.ts'],
    languageOptions: { parser },
  },
  {
    files: ['app/assets/javascripts/**/*.js', 'webpack/assets/javascripts/**/*.js'],
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
    plugins: { oracle: oracles },
    rules: { 'oracle/probe-form': 'error' },
  },
];
