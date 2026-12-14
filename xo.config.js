import eslintConfigXoReact from 'eslint-config-xo-react'

/**
@type {import('xo').FlatXoConfig}
*/
const xoConfig = [
  {
    ignores: ['dist', '**/*.md'],
  },
  ...eslintConfigXoReact({ space: true }),
  {
    // Prettier formats the code (see `yarn lint`), so xo only checks logic.
    prettier: 'compat',
    space: true,
    semicolon: false,
    rules: {
      'unicorn/filename-case': 'off',
      '@stylistic/no-mixed-operators': 'off',
      '@stylistic/jsx-tag-spacing': 'off',
      'unicorn/consistent-boolean-name': 'off',
      'unicorn/consistent-class-member-order': 'off',
      // Tests are written in src/test and run from dist/test.
      'ava/no-ignored-test-files': 'off',
      // Rows of the wave and lines of a list are fixed, so an index is an identity.
      '@eslint-react/no-array-index-key': 'off',
    },
  },
  {
    // The key handlers and the wave's cells are long but flat.
    files: ['src/sampler.ts', 'src/ui/app.tsx', 'src/ui/waveform.tsx'],
    rules: { complexity: ['error', 45] },
  },
  {
    // Shared fakes live next to the tests; they hold no tests of their own.
    files: ['src/test/**'],
    rules: {
      'node-test/no-import-test-files': 'off',
    },
  },
]

export default xoConfig
