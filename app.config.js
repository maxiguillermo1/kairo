/**
 * Expo config (source of truth for native identifiers, icons, and EAS builds).
 * JavaScript source — supports release channels via `APP_VARIANT`.
 *
 * @see docs/DEPLOYMENT.md
 */
const { withEntitlementsPlist, withPodfileProperties } = require('expo/config-plugins');
const APP_VARIANT = process.env.APP_VARIANT ?? 'production';
const IS_DEV_CLIENT = APP_VARIANT === 'development';
/** Data sync keeps in the cloud: linked to the account, used only to run the app, never to track. */
const collected = (type) => ({
    NSPrivacyCollectedDataType: `NSPrivacyCollectedDataType${type}`,
    NSPrivacyCollectedDataTypeLinked: true,
    NSPrivacyCollectedDataTypeTracking: false,
    NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
});
/**
 * Gate 4: the app's privacy manifest (Expo writes it to PrivacyInfo.xcprivacy). App Store Connect
 * refuses an upload that calls a required-reason API without a reason, and the native modules are
 * static CocoaPods libraries whose own manifests Apple doesn't always read, so the app declares what
 * they use, with the reasons that fit Kairo (app.config.test.js checks every category is covered).
 */
const privacyManifests = {
    NSPrivacyAccessedAPITypes: [
        // Files in the app's container (SQLite, AsyncStorage, React Native), and a file the person
        // picks to import.
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp', NSPrivacyAccessedAPITypeReasons: ['C617.1', '3B52.1'] },
        // The app's own settings, read only by the app.
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults', NSPrivacyAccessedAPITypeReasons: ['CA92.1'] },
        // Elapsed time between events in the app (React Native's libraries).
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategorySystemBootTime', NSPrivacyAccessedAPITypeReasons: ['35F9.1'] },
        // SQLite checks the volume it writes the database to.
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryDiskSpace', NSPrivacyAccessedAPITypeReasons: ['E174.1'] },
    ],
    NSPrivacyTracking: false,
    // Signed in, sync keeps the account's email, name and id, and the person's entries. Mood grades
    // count as Health until Maxi decides otherwise (docs/engineering/SHIP_BAR.md, open questions).
    NSPrivacyCollectedDataTypes: ['EmailAddress', 'Name', 'UserID', 'Health', 'OtherUserContent'].map(collected),
};
/**
 * Gate 4. On `pod install`, React Native copies every pod's reasons into the app's manifest. From
 * expo-file-system that adds 0A2A.1, which only a third-party SDK may give, and 85F4.1, which says the
 * app shows free disk space. Kairo doesn't. With the copy off, the app ships the manifest above and each
 * pod keeps its own in its bundle. The iOS build compares the two (scripts/check-privacy-manifest.mjs).
 */
const withOnlyDeclaredReasons = (config) => withPodfileProperties(config, (podfile) => {
    podfile.modResults['apple.privacyManifestAggregationEnabled'] = 'false';
    return podfile;
});
/**
 * `npm run phone` sets KAIRO_NO_APPLE_SIGN_IN=1 when the Mac's signing team is a free personal team,
 * which cannot sign the Sign in with Apple entitlement. That build goes on the owner's own iPhone only.
 * App Store and TestFlight builds never set it.
 */
const APPLE_SIGN_IN = process.env.KAIRO_NO_APPLE_SIGN_IN !== '1';
/** A project generated with the entitlement keeps it in its file until something takes it out. */
const withoutAppleSignIn = (config) => withEntitlementsPlist(config, (entitlements) => {
    delete entitlements.modResults['com.apple.developer.applesignin'];
    return entitlements;
});
const config = {
    name: IS_DEV_CLIENT ? 'Kairo (Dev)' : 'Kairo',
    slug: 'kairo',
    version: '0.6.0',
    /** Must match the Expo SDK in package.json so Expo Go accepts the QR manifest. */
    sdkVersion: '58.0.0',
    scheme: 'kairo',
    orientation: 'portrait',
    userInterfaceStyle: 'automatic',
    icon: './assets/images/icon.png',
    splash: {
        image: './assets/images/splash-icon.png',
        resizeMode: 'contain',
        backgroundColor: '#F2F2F7',
        dark: {
            image: './assets/images/splash-icon.png',
            resizeMode: 'contain',
            backgroundColor: '#000000',
        },
    },
    plugins: [
        'expo-sqlite',
        ...(APPLE_SIGN_IN ? ['expo-apple-authentication'] : [withoutAppleSignIn]),
        'expo-secure-store',
        'expo-web-browser',
        [
            // Decision 24: a photo for a day comes through the system photo picker, which needs no
            // permission. The module's code still references the photo library and camera permission
            // APIs, and App Store Connect refuses a binary that does without a purpose string for
            // each (ITMS-90683), so both are stated as they are. Kairo never asks for either.
            'expo-image-picker',
            {
                photosPermission: 'Kairo adds only the photos you pick to your days. It does not read the rest of your library.',
                cameraPermission: 'Kairo does not use the camera. Photos for your days come from your photo library.',
                microphonePermission: false,
            },
        ],
        [
            'expo-splash-screen',
            {
                image: './assets/images/splash-icon.png',
                resizeMode: 'contain',
                backgroundColor: '#F2F2F7',
                dark: {
                    image: './assets/images/splash-icon.png',
                    backgroundColor: '#000000',
                    resizeMode: 'contain',
                },
                imageWidth: 200,
            },
        ],
        withOnlyDeclaredReasons,
    ],
    ios: {
        bundleIdentifier: 'com.maxiguillermo.kairo',
        buildNumber: '1',
        supportsTablet: true,
        usesAppleSignIn: APPLE_SIGN_IN,
        infoPlist: {
            CFBundleDisplayName: IS_DEV_CLIENT ? 'Kairo Dev' : 'Kairo',
            // Audit row 38, decided 2026-12-06: iPhone backups keep reminders, the habits list,
            // settings and sync state. AsyncStorage leaves its folder out of backups unless this is false.
            RCTAsyncStorageExcludeFromBackup: false,
        },
        config: {
            usesNonExemptEncryption: false,
        },
        privacyManifests,
    },
    android: {
        package: 'com.maxiguillermo.kairo',
        versionCode: 1,
        permissions: [],
        adaptiveIcon: {
            foregroundImage: './assets/images/adaptive-icon.png',
            backgroundColor: '#F2F2F7',
        },
    },
    extra: {
        appVariant: APP_VARIANT,
        // `npm run phone` builds keep a launch-time log on the phone (src/perf/launchLog.js).
        ...(process.env.KAIRO_LAUNCH_LOG === '1'
            ? { launchLog: true, revision: process.env.KAIRO_REVISION ?? null }
            : {}),
        eas: {
            projectId: 'c85f5eeb-f78c-42d4-81b5-bb72a6774809',
        },
    },
};
export default config;
