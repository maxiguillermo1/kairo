/**
 * Jest config. jest-expo is the preset, and this file says only what Kairo adds to it.
 */
const expoPreset = require('jest-expo/jest-preset');

/** Packages that ship ES modules, which jest-expo leaves untransformed. FlashList's dist is ESM since 2.3. */
const ALSO_TRANSFORM = ['@shopify/flash-list'];
const ALLOW_LIST_START = '/node_modules/(?!(';

module.exports = {
    preset: 'jest-expo',
    resolver: '<rootDir>/jest.resolver.js',
    watchman: false,
    // Gesture Handler's documented Jest setup: mocks of its native module and native components.
    setupFiles: ['react-native-gesture-handler/jestSetup'],
    setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
    transformIgnorePatterns: expoPreset.transformIgnorePatterns.map((pattern) => (pattern.startsWith(ALLOW_LIST_START)
        ? pattern.replace(ALLOW_LIST_START, `${ALLOW_LIST_START}${ALSO_TRANSFORM.join('|')}|`)
        : pattern)),
    moduleNameMapper: {
        '^@/(.*)$': '<rootDir>/src/$1',
        '^@features/(.*)$': '<rootDir>/src/features/$1',
        '^@repositories/(.*)$': '<rootDir>/src/data/repositories/$1',
        '^@shared/(.*)$': '<rootDir>/src/$1',
    },
};
