/**
 * @fileoverview Which packages ship, which notice each needs, and when the carried notices drift.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { noticeDrift, noticesFor, packageDirsFromSources } = require('./thirdPartyNotices');

const MIT = (who) => `MIT License\n\nCopyright (c) ${who}\n\nThe above copyright notice and this permission notice shall be included in all copies.`;

/** A throwaway project: `{ 'node_modules/x': { pkg, files } }`. */
function project(packages) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'notices-'));
    for (const [dir, { pkg, files = {} }] of Object.entries(packages)) {
        fs.mkdirSync(path.join(root, dir), { recursive: true });
        fs.writeFileSync(path.join(root, dir, 'package.json'), JSON.stringify(pkg));
        for (const [name, text] of Object.entries(files))
            fs.writeFileSync(path.join(root, dir, name), text);
    }
    return root;
}

describe('packageDirsFromSources', () => {
    it('keeps scoped and nested packages in their own folders, and skips app sources', () => {
        expect(packageDirsFromSources([
            '/App.js',
            '\u0000polyfill:external-require',
            '/node_modules/react-native/Libraries/Core/InitializeCore.js',
            '/node_modules/react-native/index.js',
            '/node_modules/@react-native/js-polyfills/console.js',
            '/node_modules/expo/node_modules/@expo/cli/build/metro-require/require.js',
        ])).toEqual([
            'node_modules/@react-native/js-polyfills',
            'node_modules/expo/node_modules/@expo/cli',
            'node_modules/react-native',
        ]);
    });
});

describe('noticesFor', () => {
    it("carries each package's license, a family's when the package has none, and an Apache NOTICE", () => {
        const root = project({
            'node_modules/react-native': { pkg: { name: 'react-native', license: 'MIT' }, files: { LICENSE: MIT('Meta') } },
            'node_modules/@react-native/js-polyfills': { pkg: { name: '@react-native/js-polyfills', license: 'MIT' } },
            'node_modules/tiny': { pkg: { name: 'tiny', license: 'Apache-2.0' }, files: { 'LICENSE.txt': 'Apache text', NOTICE: 'Tiny notice' } },
        });
        expect(noticesFor(root, ['node_modules/tiny', 'node_modules/react-native', 'node_modules/@react-native/js-polyfills'])).toEqual([
            { name: '@react-native/js-polyfills', license: 'MIT', text: MIT('Meta') },
            { name: 'react-native', license: 'MIT', text: MIT('Meta') },
            { name: 'tiny', license: 'Apache-2.0', text: 'Apache text\n\nTiny notice' },
        ]);
    });

    it('refuses a license the app can not carry as written, and a package with no text, naming each', () => {
        const root = project({
            'node_modules/copyleft': { pkg: { name: 'copyleft', license: 'GPL-3.0' }, files: { LICENSE: 'GPL' } },
            'node_modules/bare': { pkg: { name: 'bare', license: 'MIT' } },
        });
        expect(() => noticesFor(root, ['node_modules/copyleft', 'node_modules/bare']))
            .toThrow(/copyleft: license GPL-3\.0 [^]*bare: no license text/);
    });
});

describe('noticeDrift', () => {
    const notice = (name, text = MIT(name)) => ({ name, license: 'MIT', text });
    it('names a shipped package without a notice and a notice that no longer matches', () => {
        expect(noticeDrift([notice('a', 'old')], [notice('a'), notice('b')], { allPlatforms: false }))
            .toEqual(['a: notice differs from the package\'s license', 'b: ships without a notice']);
    });
    it('names a package that no longer ships only when every platform was exported', () => {
        expect(noticeDrift([notice('a'), notice('gone')], [notice('a')], { allPlatforms: false })).toEqual([]);
        expect(noticeDrift([notice('a'), notice('gone')], [notice('a')], { allPlatforms: true })).toEqual(['gone: no longer ships']);
    });
});
