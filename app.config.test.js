/**
 * @fileoverview Native config decisions that must not change without a decision of their own.
 */
function loadConfig(variant) {
    const previous = process.env.APP_VARIANT;
    process.env.APP_VARIANT = variant;
    try {
        let config;
        jest.isolateModules(() => {
            config = require('./app.config.js').default;
        });
        return config;
    }
    finally {
        if (previous === undefined)
            delete process.env.APP_VARIANT;
        else
            process.env.APP_VARIANT = previous;
    }
}

/**
 * The privacy manifests of every package with native iOS code: what CocoaPods can link into the app.
 */
function nativeModuleManifests() {
    const fs = require('fs');
    const path = require('path');
    const plist = require('@expo/plist').default;
    const modules = path.join(__dirname, 'node_modules');
    const skip = new Set(['node_modules', 'example', 'Example', 'examples', 'android', '__tests__', 'docs', 'test', 'tests', 'fixtures']);
    const found = [];
    const walk = (dir, depth) => {
        for (const entry of depth > 5 ? [] : fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.isDirectory() && !skip.has(entry.name))
                walk(path.join(dir, entry.name), depth + 1);
            else if (entry.name === 'PrivacyInfo.xcprivacy')
                found.push(plist.parse(fs.readFileSync(path.join(dir, entry.name), 'utf8')));
        }
    };
    const packages = fs.readdirSync(modules)
        .filter((name) => !name.startsWith('.'))
        .flatMap((name) => (name.startsWith('@') ? fs.readdirSync(path.join(modules, name)).map((inner) => `${name}/${inner}`) : [name]));
    for (const name of packages) {
        const dir = path.join(modules, name);
        if (fs.existsSync(path.join(dir, 'ios')) || fs.existsSync(path.join(dir, 'apple')) || fs.readdirSync(dir).some((file) => file.endsWith('.podspec')))
            walk(dir, 0);
    }
    return found;
}

describe('app.config.js', () => {
    // Audit row 38, decided 2026-12-06 (docs/DECISIONS.md § 18). AsyncStorage leaves its folder out
    // of iPhone backups unless this Info.plist key is false, and that folder holds reminders, the
    // habits list, settings and sync state.
    it.each(['production', 'development'])('keeps AsyncStorage in iPhone backups (%s build)', (variant) => {
        expect(loadConfig(variant).ios.infoPlist.RCTAsyncStorageExcludeFromBackup).toBe(false);
    });

    // Gate 4. App Store Connect refuses an upload that calls a required-reason API with no reason in a
    // privacy manifest. The native modules are static CocoaPods libraries, whose own manifests Apple
    // doesn't always read (docs.expo.dev/guides/apple-privacy), so the app declares every category they
    // declare. Each reason must be one a module gives for that category, which catches a mistyped code,
    // and none may be 0A2A.1, a reason only a third-party SDK may give.
    it('gives a reason for every required-reason API its native modules use', () => {
        const declared = new Map(loadConfig('production').ios.privacyManifests.NSPrivacyAccessedAPITypes
            .map((type) => [type.NSPrivacyAccessedAPIType, type.NSPrivacyAccessedAPITypeReasons]));
        const used = new Map();
        for (const manifest of nativeModuleManifests()) {
            for (const type of manifest.NSPrivacyAccessedAPITypes ?? [])
                used.set(type.NSPrivacyAccessedAPIType, new Set([...(used.get(type.NSPrivacyAccessedAPIType) ?? []), ...type.NSPrivacyAccessedAPITypeReasons]));
        }
        expect(used.size).toBeGreaterThan(0);
        expect([...used.keys()].filter((category) => !declared.has(category))).toEqual([]);
        for (const [category, reasons] of declared)
            expect({ category, unsupported: reasons.filter((reason) => reason === '0A2A.1' || !used.get(category)?.has(reason)) }).toEqual({ category, unsupported: [] });
    });

    // Gate 4. Signed in, sync keeps the account's email, name and id, and the person's entries, in the
    // cloud: data collected in Apple's sense, linked to the account, for nothing but running the app.
    // Whether mood grades count as Health data is an open question (docs/engineering/SHIP_BAR.md);
    // the working answer is yes.
    it('declares no tracking, and the data sync keeps, linked to the account and used only to run the app', () => {
        const manifest = loadConfig('production').ios.privacyManifests;
        expect(manifest.NSPrivacyTracking).toBe(false);
        expect(manifest).not.toHaveProperty('NSPrivacyTrackingDomains');
        const collected = manifest.NSPrivacyCollectedDataTypes;
        expect(collected.map((type) => type.NSPrivacyCollectedDataType).sort()).toEqual([
            'NSPrivacyCollectedDataTypeEmailAddress',
            'NSPrivacyCollectedDataTypeHealth',
            'NSPrivacyCollectedDataTypeName',
            'NSPrivacyCollectedDataTypeOtherUserContent',
            'NSPrivacyCollectedDataTypeUserID',
        ]);
        for (const type of collected) {
            expect(type).toEqual({
                NSPrivacyCollectedDataType: type.NSPrivacyCollectedDataType,
                NSPrivacyCollectedDataTypeLinked: true,
                NSPrivacyCollectedDataTypeTracking: false,
                NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
            });
        }
    });
});

// Gate 6. EAS can't write an incremented build number back into a JavaScript config: with
// appVersionSource "local", a production build that sets autoIncrement stops with "autoIncrement
// option is not supported when using app.config.js" (expo/eas-cli issue 2279). With "remote", EAS
// keeps the build numbers on its servers, as Expo recommends since EAS CLI 12 (audit row 69).
describe('eas.json', () => {
    it('keeps build numbers on EAS when a profile auto-increments them', () => {
        const eas = require('./eas.json');
        const incrementing = Object.entries(eas.build).filter(([, profile]) => profile.autoIncrement).map(([name]) => name);
        expect(incrementing).toEqual(['production']);
        expect(eas.cli.appVersionSource).toBe('remote');
    });
});

// Gates 3 and 6. A free personal signing team cannot sign Sign in with Apple, so `npm run phone` can
// build without it for the owner's own iPhone. Every other build keeps it, and nothing but that one
// environment switch takes it out.
describe('Sign in with Apple', () => {
    const withSwitch = (value, load) => {
        const previous = process.env.KAIRO_NO_APPLE_SIGN_IN;
        if (value === undefined)
            delete process.env.KAIRO_NO_APPLE_SIGN_IN;
        else
            process.env.KAIRO_NO_APPLE_SIGN_IN = value;
        try {
            return load();
        }
        finally {
            if (previous === undefined)
                delete process.env.KAIRO_NO_APPLE_SIGN_IN;
            else
                process.env.KAIRO_NO_APPLE_SIGN_IN = previous;
        }
    };

    it('is in every build that does not ask to leave it out', () => {
        for (const value of [undefined, '', '0', 'true']) {
            const config = withSwitch(value, () => loadConfig('production'));
            expect({ value, uses: config.ios.usesAppleSignIn, plugin: config.plugins.includes('expo-apple-authentication') }).toEqual({ value, uses: true, plugin: true });
        }
    });

    it('is left out, with its entitlement removed, only when the phone build asks', async () => {
        const config = withSwitch('1', () => loadConfig('production'));
        expect(config.ios.usesAppleSignIn).toBe(false);
        expect(config.plugins).not.toContain('expo-apple-authentication');
        const remover = config.plugins.find((plugin) => typeof plugin === 'function' && plugin.name === 'withoutAppleSignIn');
        expect(remover).toBeDefined();
        // Run its entitlements mod on a project file that still holds the entitlement from an earlier build.
        const modded = remover({ name: 'Kairo', slug: 'kairo' });
        const held = { 'com.apple.developer.applesignin': ['Default'], 'keychain-access-groups': ['x'] };
        const result = await modded.mods.ios.entitlements({ ...modded, modResults: held, modRequest: { nextMod: async (next) => next } });
        expect(result.modResults).toEqual({ 'keychain-access-groups': ['x'] });
    });
});
