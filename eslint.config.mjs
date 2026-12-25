// Repo-wide lint. Scope is deliberately small: ESLint recommended,
// typescript-eslint recommended (syntactic, not type-checked, so the whole repo
// lints in seconds), and the two React Hooks correctness rules. Formatting and
// stylistic rules are not enforced. React code also gets the jsx-a11y recommended rules,
// and Base UI is importable only inside packages/ui (apps consume @lumacast/ui). `npm run lint` is gated in CI (tool/ci/run.mjs).
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const baseUiImports = {
  group: ['@base-ui/*', '@base-ui-components/*'],
  message: 'Base UI primitives are wrapped in packages/ui. Import the component from @lumacast/ui instead.',
};

// Stroke icons have no enclosed area, so Phosphor's duotone paints a stray square behind them.
// packages/ui/src/icons.tsx exports each one pinned to an outline weight; keep the two lists equal.
const strokeIconNames = [
  'ArrowClockwise', 'ArrowCounterClockwise', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp',
  'ArrowUUpLeft', 'ArrowsClockwise', 'ArrowsDownUp', 'ArrowsHorizontal', 'ArrowsOut', 'ArrowsOutCardinal', 'ArrowsVertical',
  'CaretDown', 'CaretLeft', 'CaretRight', 'CaretUp', 'Check', 'CircleNotch',
  'ClockCounterClockwise', 'DotsSixVertical', 'DotsThree', 'LinkBreak', 'List', 'ListNumbers',
  'Minus', 'Plus', 'Repeat', 'TextAa', 'TextAlignCenter', 'TextAlignJustify',
  'TextAlignLeft', 'TextAlignRight', 'TextB', 'TextItalic', 'TextStrikethrough', 'TextT',
  'TextUnderline', 'UploadSimple', 'Waveform', 'X',
];
const strokeIconImports = {
  name: '@phosphor-icons/react',
  importNames: strokeIconNames,
  message: 'This is a stroke icon, which must not render in duotone. Import it from @lumacast/ui.',
};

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
    'packages/stream-host/native/**',
    'packages/ndi-native/build/**',
    'packages/ndi-native/vendor/**',
    'packages/photo-native/vendor/**',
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
    files: ['apps/*/main/**/*.ts', 'packages/desktop/**/*.ts', 'packages/protocol/**/*.ts', 'packages/persistence-sqlite/**/*.ts', 'packages/engine/**/*.ts', 'packages/stream-host/**/*.ts', 'packages/agent-host/**/*.ts', 'tool/**/*.ts'],
    // The ambient yazl declaration is excluded from the root tsconfig (it would shadow @types/yazl for other apps).
    ignores: ['packages/stream-host/src/yazl.d.ts'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
    },
  },

  // Renderer and UI code runs in a browser context and uses React hooks.
  {
    files: ['apps/*/renderer/**/*.{ts,tsx}', 'packages/ui/**/*.{ts,tsx}', 'packages/canvas/**/*.{ts,tsx}', 'packages/stream-studio/**/*.{ts,tsx}', 'packages/agent-chat/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },

  // Accessibility and design-system boundary for every React surface.
  {
    files: ['apps/*/renderer/**/*.{ts,tsx}', 'packages/ui/**/*.{ts,tsx}', 'packages/canvas/**/*.{ts,tsx}', 'packages/stream-studio/**/*.{ts,tsx}', 'packages/agent-chat/**/*.{ts,tsx}'],
    ...jsxA11y.flatConfigs.recommended,
    rules: { ...jsxA11y.flatConfigs.recommended.rules },
  },
  {
    files: ['apps/**/*.{ts,tsx}', 'packages/**/*.{ts,tsx}', 'tool/**/*.{ts,tsx}'],
    ignores: ['packages/ui/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [baseUiImports] },
      ],
    },
  },

  // LumaCast draws its icons in duotone; stroke icons come from the module that keeps them outlined.
  {
    files: ['apps/cast/renderer/**/*.{ts,tsx}', 'packages/stream-studio/**/*.{ts,tsx}', 'packages/agent-chat/**/*.{ts,tsx}'],
    rules: { 'no-restricted-imports': ['error', { paths: [strokeIconImports], patterns: [baseUiImports] }] },
  },
  {
    files: ['packages/ui/**/*.{ts,tsx}'],
    ignores: ['packages/ui/src/icons.tsx'],
    rules: { 'no-restricted-imports': ['error', { paths: [strokeIconImports] }] },
  },

  // Cast renderer: the main-process bridge is reached only through the gateway
  // (apps/cast/renderer/runtime/cast-gateway.ts), which owns error reporting and
  // optimistic-update policy. env.d.ts only declares the Window member type.
  {
    files: ['apps/cast/renderer/**/*.{ts,tsx}'],
    ignores: ['apps/cast/renderer/runtime/cast-gateway.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "MemberExpression[property.name='castApi'][object.name=/^(window|globalThis|self)$/]",
          message: "Import { castApi } from '@renderer/runtime/cast-gateway' instead of reading window.castApi directly.",
        },
      ],
    },
  },

  // Audio worklet processors run in AudioWorkletGlobalScope.
  {
    files: ['apps/*/renderer/**/*-processor.js', 'packages/stream-studio/src/**/*-processor.js'],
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
      'packages/stream-host/src/ndi-host-runtime.ts',
      'packages/engine/src/ndi-native-module.ts',
    ],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },

  // CommonJS scripts.
  {
    files: ['**/*.cjs', 'packages/ndi-native/index.js', 'packages/photo-native/index.js'],
    languageOptions: { sourceType: 'commonjs', globals: { ...globals.node } },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },

  // The Electron launch check evaluates callbacks in the renderer.
  {
    files: ['tool/ci/launch-smoke.mjs', 'tests/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
]);
