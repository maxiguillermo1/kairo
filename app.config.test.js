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

describe('app.config.js', () => {
    // Audit row 38, decided 2026-12-06 (docs/DECISIONS.md § 18). AsyncStorage leaves its folder out
    // of iPhone backups unless this Info.plist key is false, and that folder holds reminders, the
    // habits list, settings and sync state.
    it.each(['production', 'development'])('keeps AsyncStorage in iPhone backups (%s build)', (variant) => {
        expect(loadConfig(variant).ios.infoPlist.RCTAsyncStorageExcludeFromBackup).toBe(false);
    });
});
