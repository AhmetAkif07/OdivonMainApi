import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
import { WHOLE_COLLECTION_READ_BASELINE } from './eslint.whole-collection-baseline.mjs';

/**
 * Firestore bills every document a query returns. These helpers read a whole tenant collection
 * (and page or filter it in memory), so each call costs one read per document. New code queries
 * only what it needs: an equality filter (store.listBy), a date range, orderBy + limit
 * (store.pageRecent / cursor paging) or count()/sum() aggregations.
 */
const WHOLE_COLLECTION_READS = [
  {
    selector: "CallExpression[callee.type='MemberExpression'][callee.property.name='list'][callee.object.name='store']",
    message: 'store.list() reads the whole collection. Use store.listBy(), pageRecent(), a range query or count().',
  },
  {
    selector:
      "CallExpression[callee.type='MemberExpression'][callee.property.name='list'][callee.object.type='MemberExpression'][callee.object.property.name='store']",
    message: 'store.list() reads the whole collection. Use store.listBy(), pageRecent(), a range query or count().',
  },
  {
    selector: "CallExpression[callee.name='listUndeleted']",
    message: 'listUndeleted() reads the whole collection. Query with filters/limit instead (liveDocs with a builder).',
  },
  {
    selector: "CallExpression[callee.name='paginateInMemory']",
    message: 'paginateInMemory() pages a fully read collection. Page in the query (orderBy + startAfter + limit).',
  },
];

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: ['dist/**', 'node_modules/**', 'coverage/**'],
  },
  {
    files: ['**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: ['src/**/*.ts'],
    ignores: ['**/*.spec.ts'],
    rules: { 'no-restricted-syntax': ['error', ...WHOLE_COLLECTION_READS] },
  },
  {
    // Code that already reads whole collections: may shrink, must not grow (Faz 1.4). Remove a file
    // from the list once it no longer needs the exception.
    files: WHOLE_COLLECTION_READ_BASELINE,
    rules: { 'no-restricted-syntax': 'off' },
  },
  {
    // Test doubles are cast freely.
    files: ['**/*.spec.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
);
