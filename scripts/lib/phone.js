/**
 * @fileoverview The decisions inside `npm run phone` and its auto-updater, kept apart from the
 * commands so Linux CI can test them. The method is Media Vault's `scripts/ios/phone.sh`: find the
 * iPhone Xcode can see, build signed, install with `devicectl`, open, and copy the app's own log off.
 */

const PLACEHOLDER = /placeholder/i;

/**
 * Reads `xcodebuild -showdestinations`. A real phone's line is
 * `{ platform:iOS, arch:arm64e, id:<udid>, name:<name> }`. Simulators, the Mac and "Any iOS Device"
 * are left out. Phones Xcode lists as ineligible come back with Xcode's reason.
 */
function phoneFromDestinations(text) {
    let phone = null;
    const ineligible = [];
    let section = 'available';
    for (const line of String(text).split('\n')) {
        if (/Ineligible destinations/i.test(line)) section = 'ineligible';
        else if (/Available destinations/i.test(line)) section = 'available';
        const body = line.match(/\{\s*(.*)\s*\}/)?.[1];
        if (!body || !/(^|,\s*)platform:iOS,/.test(body) || PLACEHOLDER.test(body)) continue;
        const field = (name) => body.match(new RegExp(`(?:^|,\\s*)${name}:([^,]*?)\\s*(?:,|$)`))?.[1] ?? null;
        const id = field('id');
        const name = field('name');
        if (!id) continue;
        if (section === 'ineligible') ineligible.push({ id, name, error: field('error') });
        else if (!phone) phone = { id, name };
    }
    return { phone, ineligible };
}

/** The team in an Apple Development certificate's subject, the way Media Vault's build.sh reads it. */
function teamFromSubject(subject) {
    return String(subject).match(/OU\s*=\s*([A-Z0-9]{10})(?![A-Z0-9])/)?.[1] ?? null;
}

function spread(values) {
    if (!values.length) return { count: 0, medianMs: null, minMs: null, maxMs: null };
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const medianMs = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    return { count: sorted.length, medianMs, minMs: sorted[0], maxMs: sorted[sorted.length - 1] };
}

/** The lines src/perf/launchLog.js writes. The contract test in phone.test.js keeps the two in step. */
function parseLaunchLines(text) {
    const entries = [];
    for (const line of String(text ?? '').split('\n')) {
        try {
            const e = JSON.parse(line);
            if (e && typeof e === 'object' && e.v === 1 && Number.isFinite(e.at)) entries.push(e);
        } catch {
            // Blank or torn line.
        }
    }
    return entries;
}

const fromReactNativeStart = (e) => (e.rn && Number.isFinite(e.rn.startTime) && Number.isFinite(e.drawnMs) ? e.drawnMs - e.rn.startTime : null);

/**
 * `fromRequestMs` is the Mac's clock at `devicectl process launch` to the phone's clock at Today's
 * first frame. It includes devicectl's own time and any clock offset, so it overstates the launch.
 * `fromReactNativeStartMs` is on one clock, the phone's, but starts when React Native does, after
 * iOS has already loaded the app.
 */
function summarizeLaunches(entries, { revision, launchRequestedAt }) {
    const mine = entries.find((e) => e.at >= launchRequestedAt) ?? null;
    const times = entries.filter((e) => e.revision === revision).map(fromReactNativeStart).filter((t) => t !== null);
    return {
        thisLaunch: mine ? { fromRequestMs: mine.at - launchRequestedAt, fromReactNativeStartMs: fromReactNativeStart(mine) } : null,
        revision: spread(times),
    };
}

function nextUpdateStep({ target, installed, failed, busy }) {
    if (!target) return 'no-target';
    if (busy) return 'busy';
    if (target === installed) return 'current';
    if (target === failed) return 'failed-before';
    return 'update';
}

const PROBLEMS = [
    [/isn't registered in your developer account/i, 'the iPhone is not registered for development yet. The script passes -allowProvisioningDeviceRegistration, so run it again with the phone unlocked; if it repeats, open ios/Kairo.xcworkspace in the phone copy once and press Run.'],
    [/developer mode/i, 'turn on Developer Mode on the iPhone (Settings → Privacy & Security → Developer Mode). It restarts. Then run this again.'],
    [/Personal development teams.*Sign in with Apple|Sign in with Apple.*Personal development team/i, 'Kairo uses Sign in with Apple, which a free Apple ID cannot sign. It needs the Apple Developer Program team that will ship Kairo.'],
    [/cannot be registered to your development team|Failed to register bundle identifier/i, 'this signing team cannot use the app id com.maxiguillermo.kairo, most likely because another of your teams registered it. Xcode → Settings → Accounts lists your teams. Run it with the owning team: KAIRO_APPLE_TEAM_ID=<its 10-character id> npm run phone.'],
    [/No Accounts|No signing certificate|no account for team/i, 'Xcode has no signing account. Add your Apple ID in Xcode → Settings → Accounts, then run this again.'],
    [/device is locked|is passcode protected/i, 'unlock the iPhone and run this again.'],
];

const PERSONAL_TEAM = /Personal development teams[^\n]*do not support the Sign in with Apple capability/i;

/** Xcode's refusal to sign Sign in with Apple with a free personal team. The build can go on without it. */
function isPersonalTeamRefusal(log) {
    return PERSONAL_TEAM.test(String(log));
}

function buildProblem(log) {
    for (const [pattern, fix] of PROBLEMS) if (pattern.test(log)) return fix;
    return null;
}

const xmlText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Every five minutes, at low priority. Not ProcessType Background: on Apple silicon that tier runs on
 * the efficiency cores only, which made Media Vault's 15-second build take six minutes (its
 * DECISIONS, measured 2026-11-28).
 */
function launchAgentPlist({ label, node, script, root, path, log }) {
    const s = (v) => `<string>${xmlText(v)}</string>`;
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${s(label)}
  <key>ProgramArguments</key><array>${s(node)}${s(script)}</array>
  <key>WorkingDirectory</key>${s(root)}
  <key>EnvironmentVariables</key><dict><key>PATH</key>${s(path)}</dict>
  <key>StartInterval</key><integer>300</integer>
  <key>RunAtLoad</key><true/>
  <key>Nice</key><integer>10</integer>
  <key>StandardOutPath</key>${s(log ?? `${root}/.tmp-phone/launchd.log`)}
  <key>StandardErrorPath</key>${s(log ?? `${root}/.tmp-phone/launchd.log`)}
</dict>
</plist>
`;
}

module.exports = { phoneFromDestinations, teamFromSubject, parseLaunchLines, summarizeLaunches, nextUpdateStep, buildProblem, isPersonalTeamRefusal, launchAgentPlist };
