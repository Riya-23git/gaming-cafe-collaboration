import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '**/src/generated/**', '**/coverage/**', 'infrastructure/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      'no-console': ['error', { allow: ['error'] }],
    },
  },
  {
    files: ['**/*.tsx'],
    plugins: { 'react-hooks': reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
  {
    // Feature code must use tenantDb()/platformDb(); only tenancy internals, health, seeds and tests may touch the raw client.
    files: ['backend/api/src/**/*.ts'],
    ignores: ['backend/api/src/tenancy/**', 'backend/api/src/lib/prisma.ts', 'backend/api/src/modules/health/**'],
    rules: {
      'no-restricted-imports': ['error', { paths: [{ name: '../../lib/prisma.js', importNames: ['basePrisma'], message: 'Use tenantDb() or platformDb() — never the unscoped client in feature code.' }] }],
    },
  },
  {
    files: ['**/server/**/*.ts', 'backend/api/prisma/seed.ts', 'backend/api/scripts/**', 'backend/api/src/integrity-audit.ts', 'scripts/**', '**/test/**', 'e2e/**'],
    rules: { 'no-console': 'off' },
  },
);
