// Jest setup (tests only).
// Keep this file tiny and deterministic.
// AsyncStorage mock (fast, deterministic).
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
// jest-expo runs with NODE_ENV=production unless the test script sets NODE_ENV=test.
// React 19 + RNTL require development `act()` — see package.json `test` script.
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
jest.mock('expo-sqlite', () => require('./src/data/persistence/sqlite/__mocks__/expoSqliteMock'));
// Worklets 0.7 throws on import without its native part. Its Jest mock is the documented setup
// (docs.swmansion.com/react-native-worklets/docs/guides/testing).
jest.mock('react-native-worklets', () => require('react-native-worklets/lib/module/mock'));
// SDK 56 makes expo/fetch the global fetch behind a lazy getter. Jest's module reset reads every
// global after each file's tests finish, and the getter's first read then logs from a torn-down
// environment, which fails the run. Reading it here, while the environment is live, resolves it.
void globalThis.fetch;
// A planted-bug check (scripts/check-planted-sync-bugs.mjs) puts a fixed bug back in one file and
// names it in .planted-bug.json. Any other run while it is in would test that bug, so it stops here.
const plantMark = require('path').join(__dirname, '.planted-bug.json');
if (require('fs').existsSync(plantMark)) {
    const plant = JSON.parse(require('fs').readFileSync(plantMark, 'utf8'));
    if (process.env.KAIRO_PLANT !== plant.id)
        throw new Error(`Planted bug ${plant.id} is in ${plant.file}. A planted-bug check is running, or one was killed before it put the file back. Wait for it, or run node scripts/check-planted-sync-bugs.mjs --put-back.`);
}
