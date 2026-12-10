// ESLint v9+ flat config — JavaScript + React Native (post TypeScript migration).

const js = require('@eslint/js');
const globals = require('globals');
const reactHooks = require('eslint-plugin-react-hooks');
const pressableHasName = require('./scripts/eslint/pressableHasName.cjs');

// Kairo's own rules. Screens are compiled JSX, so JSX accessibility linters can't read them.
const kairo = { rules: { 'pressable-has-name': pressableHasName } };

// Shared so a narrower files block can keep one rule while dropping the other (flat config
// replaces a rule's whole option list per matching block instead of merging it).
const NO_UTC_DATE_KEY = {
  selector:
    'CallExpression[callee.property.name="slice"][callee.object.type="CallExpression"][callee.object.callee.property.name="toISOString"]',
  message:
    'Do not derive date keys using `toISOString().slice(...)` (UTC). Use local date helpers (`formatDateToISO`, `getToday`) and validate with `isValidISODateKey`.',
};
const NO_INTERACTION_MANAGER = {
  selector: 'ImportSpecifier[imported.name="InteractionManager"], MemberExpression[property.name="InteractionManager"]',
  message:
    'React Native 0.87 removes InteractionManager, and on 0.81 it is a stub that runs on the next setImmediate. Use `afterCurrentWork` from src/utils for the same timing, or `afterNextFrame` for work that must wait for layout.',
};
const NO_DEPRECATED_EXTRAPOLATE = {
  selector: 'ImportDeclaration[source.value="react-native-reanimated"] ImportSpecifier[imported.name="Extrapolate"]',
  message:
    'Extrapolate is a deprecated alias of Extrapolation in Reanimated 4. Import Extrapolation. Once the alias goes, Extrapolate.CLAMP throws inside the worklet, and bundling does not catch it (audit row 21).',
};
const NO_BARE_CLOUD_SELECT = {
  selector:
    'CallExpression[callee.property.name="select"][callee.object.type="CallExpression"][callee.object.callee.property.name="from"]',
  message:
    'Read Supabase tables with selectAllRows or selectUserRow from src/cloud/sync/cloudRead.js. A bare select returns at most 1,000 rows (the project max_rows) and drops the rest without an error (audit row 37).',
};
const NO_RAW_CLOCK = {
  object: 'Date',
  property: 'now',
  message:
    'Read the clock through a named clock. A time a sync merge orders by comes from nextChangeTime() (src/data/sync/changeClock.js), which orders after every change the phone has stamped or pulled whatever its clock reads (audit row 86). An id, a backup key, or a log or report time comes from wallClockMs() (src/lib/utils/wallClock.js).',
};
/**
 * What React Native gives app code at runtime. There is no DOM, so `window`, `document` and
 * `localStorage` stay undefined and fail lint.
 */
const REACT_NATIVE_GLOBALS = Object.fromEntries([
  '__DEV__', 'console', 'process', 'require', 'global',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate',
  'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
  'fetch', 'URL', 'URLSearchParams', 'AbortController', 'TextEncoder', 'TextDecoder',
].map((name) => [name, 'readonly']));
/** @type {import('eslint').Linter.FlatConfig[]} */
module.exports = [
  {
    ignores: [
      'node_modules/**',
      'ios/**',
      'android/**',
      'dist/**',
      'build/**',
      '.expo/**',
      '.tmp-expo-export/**',
    ],
  },
  // ESLint's recommended rules on every file, with each folder's runtime globals: an undefined name,
  // unreachable code or an empty block fails lint. A constant removed in 607815c left Google sign-in
  // throwing a ReferenceError that every test mocked away (audit row 68).
  js.configs.recommended,
  { files: ['src/**/*.{js,jsx}', 'App.js'], languageOptions: { globals: REACT_NATIVE_GLOBALS } },
  {
    files: ['scripts/**/*.{js,mjs,cjs}', '.claude/**/*.{js,mjs,cjs}', '*.{js,cjs,mjs}'],
    ignores: ['App.js'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['**/*.test.{js,jsx}', 'jest.setup.js', 'src/qa/**/*.{js,jsx}', 'src/**/testing/**/*.{js,jsx}'],
    languageOptions: { globals: { ...globals.jest, ...globals.node } },
  },
  {
    files: ['**/*.{js,jsx}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: {
        ecmaFeatures: { jsx: true },
      },
    },
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      ...(reactHooks.configs?.recommended?.rules ?? {}),
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^React$' }],
      // An error, so a missing dependency can't sit among warnings nobody reads. The last six were
      // stable refs from custom hooks, now listed (gate 2).
      'react-hooks/exhaustive-deps': 'error',
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-var': 'error',
      'prefer-const': ['error', { destructuring: 'all' }],
    },
  },
  // ---------------------------------------------------------------------------
  // Module boundary guardrails (FAANG-style)
  // ---------------------------------------------------------------------------
  {
    // UI layer must never touch persistence directly.
    files: [
      'src/screens/**/*.{js,jsx}',
      'src/features/**/*.{js,jsx}',
      'src/components/**/*.{js,jsx}',
      'src/hooks/**/*.{js,jsx}',
      'src/theme/**/*.{js,jsx}',
      'src/bootstrap/**/*.{js,jsx}',
      'src/navigation/**/*.{js,jsx}',
      'src/extensions/**/*.{js,jsx}',
    ],
    rules: {
      // UI should never log directly; use security logger (redacted + prod-safe).
      'no-console': 'error',
      // Audit rows 65 and 66, by property: no object a screen can reach may carry these calls either.
      'no-restricted-properties': [
        'error',
        ...['toggleHabitForDate', 'setTrackedHabitIds', 'upsertGoal'].map((property) => ({
          property,
          message:
            "A screen sends one change, applied to what the phone holds now: setHabitChecked with the state it showed flipped, setHabitTracked, createGoal, or a goal change by id. A flip, a whole list or a whole goal from a screen undoes another phone's change that a pull brought after the screen loaded (audit rows 65 and 66).",
        })),
      ],
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@react-native-async-storage/async-storage',
              message:
                'Do not import AsyncStorage in UI code (screens/components/hooks). Import persistence APIs from the `src/storage` façade (e.g. `import { getEntry } from "../storage"`).',
            },
          ],
          patterns: [
            {
              group: ['**/data/storage/**', '**/lib/storage/**'],
              message:
                'Do not import `src/data/storage/*` or other deep storage internals from UI. Import from `src/storage` only.',
            },
            {
              group: ['../lib/**', '../../lib/**', '../../../lib/**', '@/lib/**', '**/src/lib/**'],
              message:
                'UI code must not import from `src/lib/*` directly. Import pure helpers from `utils` (and `types`) and runtime services from `security` / `storage` facades.',
            },
            {
              group: ['../data/**', '../../data/**', '../../../data/**', '@/data/**', '**/src/data/**'],
              message:
                'UI code must not import from `data/*` directly. Import persistence APIs from the `storage` facade.',
            },
            {
              // Audit rows 65 and 66: a screen shows what it loaded and doesn't hear about a pull.
              group: ['@/storage', '**/storage'],
              importNames: ['toggleHabitForDate', 'setTrackedHabitIds', 'upsertGoal'],
              message:
                "A screen sends one change, applied to what the phone holds now: setHabitChecked with the state it showed flipped, setHabitTracked, createGoal, or a goal change by id. A flip, a whole list or a whole goal from a screen undoes another phone's change that a pull brought after the screen loaded (audit rows 65 and 66).",
            },
          ],
        },
      ],
    },
  },
  {
    // Domain must remain pure (no React, no UI, no storage).
    files: ['src/domain/**/*.{js,jsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'react',
              message: 'Domain must not import React. Keep domain pure and framework-free.',
            },
            {
              name: 'react-native',
              message: 'Domain must not import React Native. Keep domain pure and framework-free.',
            },
            {
              name: '@react-navigation/native',
              message: 'Domain must not import navigation. Keep domain pure and framework-free.',
            },
            {
              name: '@react-native-async-storage/async-storage',
              message:
                'Domain must not import AsyncStorage. Persist only in `src/data/storage`; screens use the `src/storage` façade.',
            },
          ],
          patterns: [
            {
              group: [
                '**/screens/**',
                '**/features/**',
                '**/components/**',
                '**/navigation/**',
                '**/data/storage/**',
                '**/lib/storage/**',
                '**/storage/**',
              ],
              message: 'Domain must not import UI/navigation/storage layers.',
            },
          ],
        },
      ],
    },
  },
  {
    // Logic must remain pure (beginner-friendly replacement for `domain`).
    files: ['src/logic/**/*.{js,jsx}', 'src/insights/**/*.{js,jsx}', 'src/utils/**/*.{js,jsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'react',
              message: 'Pure layers must not import React.',
            },
            {
              name: 'react-native',
              message: 'Pure layers must not import React Native.',
            },
            {
              name: '@react-navigation/native',
              message: 'Pure layers must not import navigation.',
            },
            {
              name: '@react-native-async-storage/async-storage',
              message: 'Pure layers must not import AsyncStorage.',
            },
          ],
          patterns: [
            {
              group: [
                '**/screens/**',
                '**/features/**',
                '**/components/**',
                '**/navigation/**',
                '**/data/storage/**',
                '**/lib/storage/**',
                '**/storage/**',
              ],
              message: 'Pure layers must not import UI/navigation/storage layers.',
            },
          ],
        },
      ],
    },
  },
  {
    // Data layer must not import UI or navigation (prevents hidden coupling).
    files: ['src/data/**/*.{js,jsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/screens/**', '**/features/**', '**/components/**', '**/navigation/**', '**/theme/**', '**/ui/**', '**/perf'],
              message: 'Data layer must not import UI/navigation/theme/perf barrels. Keep persistence isolated and reusable.',
            },
          ],
        },
      ],
    },
  },
  {
    // Storage layer must not import UI or navigation.
    files: ['src/storage/**/*.{js,jsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/screens/**', '**/features/**', '**/components/**', '**/navigation/**'],
              message: 'Storage layer must not import UI/navigation. Keep persistence isolated and reusable.',
            },
          ],
        },
      ],
    },
  },
  {
    // Date-key safety: prevent accidental UTC date-key derivation via `toISOString().slice(...)`.
    // This is a common footgun that breaks local-day semantics near midnight/DST.
    files: ['src/**/*.{js,jsx}'],
    rules: {
      'no-restricted-syntax': ['error', NO_UTC_DATE_KEY, NO_INTERACTION_MANAGER, NO_DEPRECATED_EXTRAPOLATE],
    },
  },
  {
    // docs/ACCESSIBILITY.md: every pressable has a name VoiceOver can read and a role (gate 5).
    files: ['src/**/*.{js,jsx}'],
    ignores: ['src/**/*.test.{js,jsx}'],
    plugins: { kairo },
    rules: {
      'kairo/pressable-has-name': 'error',
    },
  },
  {
    // Cloud reads have one paved road, which pages past the server's row cap (audit row 37).
    files: ['src/cloud/**/*.{js,jsx}'],
    ignores: ['src/cloud/sync/cloudRead.js', 'src/cloud/**/*.test.{js,jsx}', 'src/cloud/sync/testing/**'],
    rules: {
      'no-restricted-syntax': ['error', NO_UTC_DATE_KEY, NO_INTERACTION_MANAGER, NO_DEPRECATED_EXTRAPOLATE, NO_BARE_CLOUD_SELECT],
    },
  },
  {
    // Audit row 86: the data layers read the clock through nextChangeTime() or wallClockMs(), so each
    // read says whether a merge orders by it.
    files: ['src/data/**/*.{js,jsx}', 'src/cloud/**/*.{js,jsx}', 'src/lib/**/*.{js,jsx}', 'src/storage/**/*.{js,jsx}'],
    ignores: ['src/data/sync/changeClock.js', 'src/lib/utils/wallClock.js', 'src/**/*.test.{js,jsx}', 'src/**/testing/**'],
    rules: {
      'no-restricted-properties': ['error', NO_RAW_CLOCK],
    },
  },
  {
    // Hook unit tests may import AsyncStorage + storage test helpers (not product hooks).
    files: ['src/hooks/**/*.test.{js,jsx}'],
    rules: {
      'no-restricted-imports': 'off',
      'no-console': 'off',
    },
  },
  {
    // Tests name the stale-copy writes to check a screen never calls them, or to set up a phone.
    files: ['src/**/*.test.{js,jsx}'],
    rules: {
      'no-restricted-properties': 'off',
    },
  },
];

