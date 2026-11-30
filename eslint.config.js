export default [{
  files: ['bin/**/*.js', 'src/**/*.js', 'scripts/**/*.js', 'test/**/*.js'],
  languageOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
    globals: {
      Buffer: 'readonly',
      URL: 'readonly',
      console: 'readonly',
      document: 'readonly',
      fetch: 'readonly',
      navigator: 'readonly',
      process: 'readonly',
      window: 'readonly',
    },
  },
  rules: {
    'no-debugger': 'error',
    'no-dupe-keys': 'error',
    'no-eval': 'error',
    'no-implied-eval': 'error',
    'no-new-func': 'error',
    'no-undef': 'error',
    'no-unreachable': 'error',
    'no-unsafe-finally': 'error',
    'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
    'valid-typeof': 'error',
  },
}];
