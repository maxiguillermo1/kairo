const {
    phoneFromDestinations,
    teamFromSubject,
    parseLaunchLines,
    summarizeLaunches,
    nextUpdateStep,
    buildProblem,
    isPersonalTeamRefusal,
    launchAgentPlist,
} = require('./phone');

const DESTINATIONS = `
	Available destinations for the "Kairo" scheme:
		{ platform:macOS, arch:arm64, variant:Designed for [iPad,iPhone], id:00006001-AAAA, name:My Mac }
		{ platform:iOS, id:dvtdevice-DVTiPhonePlaceholder-iphoneos:placeholder, name:Any iOS Device }
		{ platform:iOS Simulator, id:7D3C-SIM, OS:26.4, name:iPhone 17 Pro }
		{ platform:iOS, arch:arm64e, id:00008150-001A2B3C4D5E, name:Maxi’s iPhone }

	Ineligible destinations for the "Kairo" scheme:
		{ platform:iOS, arch:arm64e, id:00008110-0FFF, name:Old iPhone, error:Developer Mode disabled }
`;

describe('phoneFromDestinations', () => {
    it('picks the first real iPhone Xcode can run on', () => {
        expect(phoneFromDestinations(DESTINATIONS)).toEqual({
            phone: { id: '00008150-001A2B3C4D5E', name: 'Maxi’s iPhone' },
            ineligible: [{ id: '00008110-0FFF', name: 'Old iPhone', error: 'Developer Mode disabled' }],
        });
    });

    it('finds none among Simulators, the Mac and the placeholder', () => {
        const text = DESTINATIONS.split('\n').filter((l) => !l.includes('Maxi')).join('\n');
        expect(phoneFromDestinations(text).phone).toBeNull();
        expect(phoneFromDestinations('').phone).toBeNull();
    });
});

describe('teamFromSubject', () => {
    it('reads the ten-character team from an Apple Development certificate', () => {
        expect(teamFromSubject('subject=UID=ABCDE12345, CN=Apple Development: maxi@example.com (XYZ987), OU=AB12CD34EF, O=Maxi Guillermo, C=US')).toBe('AB12CD34EF');
        expect(teamFromSubject('subject= /UID=1/CN=Apple Development: x/OU=QWERTY1234/O=x')).toBe('QWERTY1234');
    });

    it('is null without one', () => {
        expect(teamFromSubject('')).toBeNull();
        expect(teamFromSubject('subject=CN=Someone, OU=short')).toBeNull();
    });
});

describe('parseLaunchLines', () => {
    it('reads what the app writes', () => {
        const { appendLaunchLine } = require('../../src/perf/launchLog');
        const entry = { v: 1, at: 5, revision: 'abc', drawnMs: 600, rn: null };
        let text = appendLaunchLine(null, { v: 1, at: 4 });
        text = appendLaunchLine(text, entry);
        expect(parseLaunchLines(`${text}{"v":1,"at":`)).toEqual([{ v: 1, at: 4 }, entry]);
    });
});

describe('summarizeLaunches', () => {
    const rn = { startTime: 50, initializeRuntimeStart: 60, executeJavaScriptBundleEntryPointStart: 200, endTime: 400 };
    const entries = [
        { v: 1, at: 1000, revision: 'old', drawnMs: 900, rn },
        { v: 1, at: 2000, revision: 'abc', drawnMs: 700, rn },
        { v: 1, at: 3000, revision: 'abc', drawnMs: 650, rn },
        { v: 1, at: 4000, revision: 'abc', drawnMs: 800, rn: null },
        { v: 1, at: 5200, revision: 'abc', drawnMs: 610, rn },
    ];

    it('times this launch from the launch request, and the revision from React Native start', () => {
        const s = summarizeLaunches(entries, { revision: 'abc', launchRequestedAt: 5000 });
        expect(s.thisLaunch).toEqual({ fromRequestMs: 200, fromReactNativeStartMs: 560 });
        expect(s.revision).toEqual({ count: 3, medianMs: 600, minMs: 560, maxMs: 650 });
    });

    it('has no launch of its own when none came after the request', () => {
        const s = summarizeLaunches(entries, { revision: 'none', launchRequestedAt: 9000 });
        expect(s.thisLaunch).toBeNull();
        expect(s.revision).toEqual({ count: 0, medianMs: null, minMs: null, maxMs: null });
    });
});

describe('nextUpdateStep', () => {
    it('updates only to a revision that is new, not failed, while no other update runs', () => {
        expect(nextUpdateStep({ target: 'b', installed: 'a', failed: null, busy: false })).toBe('update');
        expect(nextUpdateStep({ target: 'b', installed: 'b', failed: null, busy: false })).toBe('current');
        expect(nextUpdateStep({ target: 'b', installed: 'a', failed: 'b', busy: false })).toBe('failed-before');
        expect(nextUpdateStep({ target: 'b', installed: 'a', failed: null, busy: true })).toBe('busy');
        expect(nextUpdateStep({ target: null, installed: 'a', failed: null, busy: false })).toBe('no-target');
    });
});

describe('buildProblem', () => {
    it('names the fix for the stops a first phone build meets', () => {
        expect(buildProblem("error: Device isn't registered in your developer account")).toMatch(/registered/);
        expect(buildProblem('error: Developer Mode disabled on the device')).toMatch(/Developer Mode/);
        expect(buildProblem('error: Personal development teams, including "Maxi", do not support the Sign in with Apple capability.')).toMatch(/Apple Developer Program/);
        expect(buildProblem('error: No Accounts: Add a new account in Accounts settings.')).toMatch(/Xcode → Settings → Accounts/);
        expect(buildProblem('error: Failed to register bundle identifier: The app identifier "com.maxiguillermo.kairo" cannot be registered to your development team because it is not available.')).toMatch(/KAIRO_APPLE_TEAM_ID/);
        expect(buildProblem('** BUILD SUCCEEDED **')).toBeNull();
    });
});

describe('isPersonalTeamRefusal', () => {
    it('knows Xcode\'s refusal to sign Sign in with Apple with a free team, and nothing else', () => {
        expect(isPersonalTeamRefusal('/x/Kairo.xcodeproj: error: Personal development teams, including "Maxi Guillermo", do not support the Sign in with Apple capability. (in target \'Kairo\' from project \'Kairo\')')).toBe(true);
        expect(isPersonalTeamRefusal("error: Device isn't registered in your developer account")).toBe(false);
        expect(isPersonalTeamRefusal('error: Personal development teams do not support the Push Notifications capability.')).toBe(false);
        expect(isPersonalTeamRefusal('** BUILD SUCCEEDED **')).toBe(false);
    });
});

describe('launchAgentPlist', () => {
    it('runs the updater every five minutes at low priority, not in the background tier', () => {
        const xml = launchAgentPlist({ label: 'com.example.update', node: '/opt/homebrew/bin/node', script: '/Users/m/Dev/k&k/scripts/phone-auto-update.mjs', root: '/Users/m/Dev/k&k', path: '/usr/bin' });
        expect(xml).toContain('<key>StartInterval</key><integer>300</integer>');
        expect(xml).toContain('<key>Nice</key><integer>10</integer>');
        expect(xml).not.toContain('ProcessType');
        expect(xml).toContain('<string>/Users/m/Dev/k&amp;k/scripts/phone-auto-update.mjs</string>');
        expect(xml).not.toMatch(/k&k/);
    });
});
