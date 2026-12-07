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
jest.mock('react-native-draggable-flatlist', () => {
    const React = require('react');
    const { ScrollView } = require('react-native');
    const List = React.forwardRef((props, ref) => {
        const { data = [], renderItem, ListHeaderComponent, ListFooterComponent, ...rest } = props;
        const children = [];
        if (ListHeaderComponent) {
            children.push(React.createElement(ListHeaderComponent, { key: '_hdr' }));
        }
        data.forEach((item, index) => {
            children.push(renderItem({
                item,
                getIndex: () => index,
                drag: () => { },
                isActive: false,
            }));
        });
        if (ListFooterComponent) {
            children.push(React.createElement(ListFooterComponent, { key: '_ftr' }));
        }
        return React.createElement(ScrollView, Object.assign({ ref }, rest), ...children);
    });
    return {
        __esModule: true,
        default: List,
        ScaleDecorator: (p) => p.children,
    };
});
