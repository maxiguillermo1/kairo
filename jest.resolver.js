/**
 * Jest resolver: React Native's, with Reanimated's in front of it.
 *
 * jest-expo uses React Native's resolver, which lets tests reach `react-native` files its `exports`
 * map hides. Reanimated 4.7 needs its own as well (`react-native-reanimated/jest/resolver`, which
 * chains Worklets'). It loads the JavaScript versions of a few Reanimated files and of Worklets,
 * because their `.native` versions need the native runtime and throw under Jest. Reanimated's
 * resolver ends in Jest's default one, so React Native's is passed to it as that default.
 */
const reactNative = require('@react-native/jest-preset/jest/resolver');
const reanimated = require('react-native-reanimated/jest/resolver');

module.exports = (request, options) => reanimated(request, {
    ...options,
    defaultResolver: (path, inner) => reactNative(path, { ...inner, defaultResolver: options.defaultResolver }),
});
