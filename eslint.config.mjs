// Repo-wide lint. Scope is deliberately small: ESLint recommended,
// typescript-eslint recommended (syntactic, not type-checked, so the whole repo
// lints in seconds), and the two React Hooks correctness rules. Formatting and
// stylistic rules are not enforced. `npm run lint` is gated in CI (tool/ci/run.mjs).
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig([
  globalIgnores([
    '**/node_modules/**',
    '**/out/**',
    '**/dist/**',
    '**/build/**',
    '**/coverage/**',
    '**/test-results/**',
    '**/.electron-dev-dist/**',
    '**/.npm-cache/**',
    'output/**',
    'logs/**',
    '.local/**',
    'apps/*/output/**',
    'apps/*/resources/**',
    'apps/stream/native/**',
    'packages/ndi-native/build/**',
    'packages/ndi-native/vendor/**',
    // Deliberately malformed inputs for the architecture checker's own tests.
    'tool/fixtures/**',
    'tests/**/fixtures/**',
  ]),

  js.configs.recommended,
  tseslint.configs.recommended,

  {
    languageOptions: { globals: { ...globals.node } },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
      // Closures that read a binding assigned later (test fixtures, forward refs) need `let`.
      'prefer-const': ['error', { ignoreReadBeforeAssign: true }],
      // Validators here reject untrusted names, paths and filenames by matching
      // control characters on purpose; that is the rule's only legitimate use case.
      'no-control-regex': 'off',
      '@typescript-eslint/no-explicit-any': 'error',
      // `interface X extends Y {}` is the established way to name a specialised generic.
      '@typescript-eslint/no-empty-object-type': ['error', { allowInterfaces: 'with-single-extends' }],
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-expect-error': 'allow-with-description',
          'ts-ignore': true,
          'ts-nocheck': true,
          'ts-check': false,
          minimumDescriptionLength: 10,
        },
      ],
    },
  },

  // Type-aware promise safety, scoped to the main-process / IPC / trust-boundary
  // code where a dropped rejection loses an error report or a handler promise
  // is silently ignored. Only these two rules are type-aware (the rest of the
  // repo stays syntactic and fast), so the type program is built for just these
  // files.
  {
    files: ['apps/*/main/**/*.ts', 'packages/desktop/**/*.ts', 'packages/protocol/**/*.ts', 'packages/persistence-sqlite/**/*.ts', 'packages/engine/**/*.ts', 'tool/**/*.ts'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
    },
  },

  // Renderer and UI code runs in a browser context and uses React hooks.
  {
    files: ['apps/*/renderer/**/*.{ts,tsx}', 'packages/ui/**/*.{ts,tsx}', 'packages/canvas/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },

  // Audio worklet processors run in AudioWorkletGlobalScope.
  {
    files: ['apps/*/renderer/**/*-processor.js'],
    languageOptions: {
      sourceType: 'script',
      globals: {
        AudioWorkletProcessor: 'readonly',
        registerProcessor: 'readonly',
        sampleRate: 'readonly',
        currentTime: 'readonly',
        currentFrame: 'readonly',
      },
    },
  },

  // Native addons are loaded lazily and synchronously from CommonJS main-process
  // bundles; a static ESM import would load the binary at startup (and in tests).
  {
    files: [
      'apps/cast/main/ndi/ndi-gpu-output.ts',
      'apps/cast/main/ndi/ndi-service-proxy.ts',
      'apps/stream/main/ndi-host-runtime.ts',
      'packages/engine/src/ndi-native-module.ts',
    ],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },

  // CommonJS scripts.
  {
    files: ['**/*.cjs', 'packages/ndi-native/index.js'],
    languageOptions: { sourceType: 'commonjs', globals: { ...globals.node } },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },

  // End-to-end scripts run Node-side but pass callbacks that execute in the
  // page, so both global sets apply.
  {
    files: ['apps/*/e2e/**/*.mjs', 'tests/**/*.smoke.mjs', 'tool/ci/launch-smoke.mjs'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },

  // Tests run in both node and jsdom, and use vitest globals.
  {
    files: ['tests/**/*.{ts,tsx}', 'vitest.setup.ts'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    // The one test override: hoisted vi.mock factories, fake component props and
    // partial Electron/IPC doubles are deliberately loosely typed, and typing
    // every double precisely would add noise without catching defects.
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
]);
