/**
 * @fileoverview Gate 4. The manifest a build ships must say exactly what app.config.js declares.
 */
const { manifestDifferences } = require('./privacyManifest');

const declared = () => JSON.parse(JSON.stringify(require('../../app.config.js').default.ios.privacyManifests));
const category = (manifest, name) => manifest.NSPrivacyAccessedAPITypes.find((type) => type.NSPrivacyAccessedAPIType === `NSPrivacyAccessedAPICategory${name}`);

describe('manifestDifferences', () => {
    it('finds nothing when the build ships the declaration, in any order', () => {
        const built = declared();
        built.NSPrivacyAccessedAPITypes.reverse();
        for (const type of built.NSPrivacyAccessedAPITypes)
            type.NSPrivacyAccessedAPITypeReasons.reverse();
        built.NSPrivacyCollectedDataTypes.reverse();
        expect(manifestDifferences(declared(), built)).toEqual([]);
    });

    // What iOS build run 47785159350 shipped: React Native had copied expo-file-system's reasons in.
    it('names the reasons a build copied in from a pod', () => {
        const built = declared();
        category(built, 'FileTimestamp').NSPrivacyAccessedAPITypeReasons = ['0A2A.1', '3B52.1', 'C617.1'];
        category(built, 'DiskSpace').NSPrivacyAccessedAPITypeReasons = ['E174.1', '85F4.1'];
        expect(manifestDifferences(declared(), built).sort()).toEqual([
            'NSPrivacyAccessedAPICategoryDiskSpace: the build adds 85F4.1',
            'NSPrivacyAccessedAPICategoryFileTimestamp: the build adds 0A2A.1',
        ]);
    });

    it('names a reason or a category the build drops', () => {
        const built = declared();
        category(built, 'UserDefaults').NSPrivacyAccessedAPITypeReasons = [];
        built.NSPrivacyAccessedAPITypes = built.NSPrivacyAccessedAPITypes.filter((type) => type !== category(built, 'SystemBootTime'));
        expect(manifestDifferences(declared(), built).sort()).toEqual([
            'NSPrivacyAccessedAPICategorySystemBootTime: the build drops 35F9.1',
            'NSPrivacyAccessedAPICategorySystemBootTime: the build leaves this category out',
            'NSPrivacyAccessedAPICategoryUserDefaults: the build drops CA92.1',
        ]);
    });

    it('names a category only the build declares', () => {
        const built = declared();
        built.NSPrivacyAccessedAPITypes.push({ NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryActiveKeyboards', NSPrivacyAccessedAPITypeReasons: ['3EC4.1'] });
        expect(manifestDifferences(declared(), built).sort()).toEqual([
            'NSPrivacyAccessedAPICategoryActiveKeyboards: only the build declares this category',
            'NSPrivacyAccessedAPICategoryActiveKeyboards: the build adds 3EC4.1',
        ]);
    });

    it('names a change to tracking or to the data collected', () => {
        const built = declared();
        built.NSPrivacyTracking = true;
        built.NSPrivacyTrackingDomains = ['example.com'];
        built.NSPrivacyCollectedDataTypes[0].NSPrivacyCollectedDataTypeTracking = true;
        built.NSPrivacyCollectedDataTypes.pop();
        const differences = manifestDifferences(declared(), built);
        expect(differences).toHaveLength(4);
        expect(differences.join('\n')).toMatch(/NSPrivacyCollectedDataTypeEmailAddress: the build declares .*"tracking":true/);
        expect(differences.join('\n')).toMatch(/NSPrivacyCollectedDataTypeOtherUserContent: the build declares nothing/);
        expect(differences).toContain('NSPrivacyTracking: the build says true, app.config.js false');
        expect(differences).toContain('NSPrivacyTrackingDomains: the build lists "example.com", app.config.js ""');
    });
});
