/**
 * `npm run phone` and its auto-updater, run end to end on Linux with stand-ins for Xcode, devicectl,
 * CocoaPods, npm and the signing tools. Git is real. The stand-ins log every call with the
 * environment it ran in, so the test checks order and inputs, the way Media Vault's
 * scripts/test-auto-update.sh checks its updater.
 */
const { spawnSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

jest.setTimeout(60_000);

const repoRoot = path.resolve(__dirname, '..');

const STAND_IN = `#!/bin/bash
# $0 is the stand-in's own name. One line per call: name, then the arguments, then the build env.
name=$(basename "$0")
echo "$name $* | APP_VARIANT=$APP_VARIANT KAIRO_LAUNCH_LOG=$KAIRO_LAUNCH_LOG KAIRO_REVISION=$KAIRO_REVISION NO_APPLE=$KAIRO_NO_APPLE_SIGN_IN" >> "$CALLS"
arg() { local want=$1; shift; while [ $# -gt 0 ]; do [ "$1" = "$want" ] && { echo "$2"; return; }; shift; done; }
case "$name" in
  npm) mkdir -p node_modules ;;
  npx) mkdir -p ios/Kairo.xcworkspace ;;
  pod) ;;
  security) echo "-----BEGIN CERTIFICATE-----" ;;
  openssl) echo "subject=UID=X, CN=Apple Development: m (Y), OU=AB12CD34EF, O=M, C=US" ;;
  xcodebuild)
    if [[ " $* " == *" -showdestinations "* ]]; then
      echo '	Available destinations for the "Kairo" scheme:'
      [ -n "$PHONE" ] && echo '		{ platform:iOS, arch:arm64e, id:00008150-TEST, name:Test iPhone }'
      echo '		{ platform:iOS Simulator, id:SIM, OS:26.4, name:iPhone 17 Pro }'
      exit 0
    fi
    if [ -n "$BUILD_ERROR" ]; then echo "error: $BUILD_ERROR"; echo "** BUILD FAILED **"; exit 65; fi
    if [ -n "$PERSONAL_TEAM" ] && [ "$KAIRO_NO_APPLE_SIGN_IN" != "1" ]; then
      echo "/x/Kairo.xcodeproj: error: Personal development teams, including T, do not support the Sign in with Apple capability. (in target 'Kairo')"
      echo "** BUILD FAILED **"; exit 65
    fi
    app="$(arg -derivedDataPath "$@")/Build/Products/Release-iphoneos/Kairo.app"
    mkdir -p "$app" && echo "bundle" > "$app/main.jsbundle"
    echo "** BUILD SUCCEEDED **" ;;
  xcrun)
    case "$3 $4" in
      "copy from")
        [ -f "$STATE/launched" ] || exit 1
        at=$(( $(cat "$STATE/launched") + 640 ))
        printf '{"v":1,"at":%s,"revision":"%s","drawnMs":900,"rn":{"startTime":300,"initializeRuntimeStart":320,"executeJavaScriptBundleEntryPointStart":500,"endTime":700}}\\n' "$at" "$KAIRO_TEST_REVISION" > "$(arg --destination "$@")" ;;
      "install app") ;;
      "process launch") echo $(( $(date +%s%N) / 1000000 )) > "$STATE/launched" ;;
    esac ;;
esac
`;

function setup() {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kairo-phone-'));
    const repo = path.join(base, 'kairo');
    const bin = path.join(base, 'bin');
    const state = path.join(base, 'state');
    for (const dir of [path.join(repo, 'scripts', 'lib'), bin, state]) fs.mkdirSync(dir, { recursive: true });
    for (const file of ['scripts/phone.mjs', 'scripts/phone-auto-update.mjs', 'scripts/lib/phone.js']) {
        fs.copyFileSync(path.join(repoRoot, file), path.join(repo, file));
    }
    fs.writeFileSync(path.join(repo, 'package-lock.json'), '{}\n');
    fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\nios/\n.tmp-*/\n.env\n');
    fs.writeFileSync(path.join(repo, '.env'), 'EXPO_PUBLIC_SUPABASE_URL=stand-in\n');
    for (const name of ['npm', 'npx', 'pod', 'security', 'openssl', 'xcodebuild', 'xcrun']) {
        fs.writeFileSync(path.join(bin, name), STAND_IN, { mode: 0o755 });
    }
    const darwin = path.join(base, 'darwin.mjs');
    fs.writeFileSync(darwin, "Object.defineProperty(process, 'platform', { value: 'darwin' });\n");
    const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'one');
    const origin = path.join(base, 'origin.git');
    execFileSync('git', ['clone', '-q', '--bare', repo, origin]);
    git('remote', 'add', 'origin', origin);
    const revision = git('rev-parse', '--short', 'HEAD');
    const env = (extra = {}) => ({
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        NODE_OPTIONS: `--import=${darwin}`,
        CALLS: path.join(base, 'calls.log'),
        STATE: state,
        KAIRO_TEST_REVISION: revision,
        KAIRO_PHONE_WORKTREE: path.join(base, 'kairo-phone'),
        ...extra,
    });
    const calls = () => (fs.existsSync(path.join(base, 'calls.log')) ? fs.readFileSync(path.join(base, 'calls.log'), 'utf8').trim().split('\n') : []);
    const phone = (args, extra) => spawnSync(process.execPath, [path.join(repo, 'scripts', 'phone.mjs'), ...args], { cwd: repo, env: env(extra), encoding: 'utf8' });
    const update = (extra) => spawnSync(process.execPath, [path.join(repo, 'scripts', 'phone-auto-update.mjs')], { cwd: repo, env: env(extra), encoding: 'utf8' });
    return { base, repo, revision, calls, phone, update, out: path.join(repo, '.tmp-phone') };
}

const index = (calls, pattern) => calls.findIndex((c) => pattern.test(c));

describe('npm run phone', () => {
    it('copies the old log off, builds signed Release, installs, opens, and reports this launch', () => {
        const t = setup();
        const r = t.phone(['--wait-minutes', '0'], { PHONE: '1' });
        expect(r.stdout).toContain(`DONE: Kairo ${t.revision} is on Test iPhone and open.`);
        expect(r.status).toBe(0);

        const calls = t.calls();
        const build = calls.find((c) => /^xcodebuild .* build \|/.test(c));
        expect(build).toMatch(/-configuration Release/);
        expect(build).toMatch(/-destination id=00008150-TEST/);
        expect(build).toMatch(/DEVELOPMENT_TEAM=AB12CD34EF/);
        expect(build).toMatch(/-allowProvisioningDeviceRegistration/);
        expect(build).toContain(`APP_VARIANT=production KAIRO_LAUNCH_LOG=1 KAIRO_REVISION=${t.revision} NO_APPLE=`);
        expect(build).toMatch(/NO_APPLE=$/);
        expect(r.stdout).not.toMatch(/free/);
        expect(calls.find((c) => c.startsWith('npx expo prebuild'))).toContain(`KAIRO_LAUNCH_LOG=1 KAIRO_REVISION=${t.revision}`);

        const firstCopy = index(calls, /^xcrun devicectl device copy from/);
        const install = index(calls, /^xcrun devicectl device install app/);
        const launch = index(calls, /^xcrun devicectl device process launch/);
        expect(firstCopy).toBeGreaterThan(-1);
        expect(firstCopy).toBeLessThan(install);
        expect(install).toBeLessThan(launch);

        expect(JSON.parse(fs.readFileSync(path.join(t.out, 'installed.json'), 'utf8')).revision).toBe(t.revision);
        const results = JSON.parse(fs.readFileSync(path.join(t.out, t.revision, 'results.json'), 'utf8'));
        expect(results.thisLaunch.fromReactNativeStartMs).toBe(600);
        expect(results.thisLaunch.fromRequestMs).toBeGreaterThanOrEqual(600);
        expect(r.stdout).toMatch(/That is 600 ms from the JavaScript starting/);
        expect(fs.readFileSync(path.join(t.base, 'kairo-phone', '.env'), 'utf8')).toContain('stand-in');
        expect(execFileSync('git', ['-C', t.repo, 'status', '--porcelain'], { encoding: 'utf8' })).toBe('');
    });

    it('stops with code 3 and builds nothing when no iPhone is in reach', () => {
        const t = setup();
        const r = t.phone(['--wait-minutes', '0'], { PHONE: '' });
        expect(r.status).toBe(3);
        expect(r.stdout).toMatch(/Xcode sees no iPhone/);
        // Again with the phone copy's iOS project already there: the updater's usual case.
        const again = t.phone(['--wait-minutes', '0'], { PHONE: '' });
        expect(again.status).toBe(3);
        expect(t.calls().filter((c) => c.startsWith('npx expo prebuild'))).toHaveLength(1);
        expect(t.calls().some((c) => /^xcodebuild .* build \|/.test(c) || /install app/.test(c))).toBe(false);
    });

    it('names the fix when the build stops, and installs nothing', () => {
        const t = setup();
        const r = t.phone(['--wait-minutes', '0'], { PHONE: '1', BUILD_ERROR: 'Developer Mode disabled' });
        expect(r.status).toBe(1);
        expect(r.stdout).toMatch(/turn on Developer Mode/);
        expect(t.calls().some((c) => /install app/.test(c))).toBe(false);
    });
});

describe('a free personal signing team', () => {
    const builds = (calls) => calls.filter((c) => /^xcodebuild .* build \|/.test(c));
    const prebuilds = (calls) => calls.filter((c) => c.startsWith('npx expo prebuild'));

    it('gets Kairo without Sign in with Apple after Xcode refuses it, and later runs skip the refused build', () => {
        const t = setup();
        const first = t.phone(['--wait-minutes', '0'], { PHONE: '1', PERSONAL_TEAM: '1' });
        expect(first.stdout).toContain('free personal team');
        expect(first.stdout).toContain(`DONE: Kairo ${t.revision} is on Test iPhone and open.`);
        expect(first.status).toBe(0);
        let calls = t.calls();
        expect(prebuilds(calls).map((c) => /NO_APPLE=1$/.test(c))).toEqual([false, true]);
        expect(builds(calls).map((c) => /NO_APPLE=1$/.test(c))).toEqual([false, true]);
        expect(calls.filter((c) => /install app/.test(c))).toHaveLength(1);

        const second = t.phone(['--wait-minutes', '0'], { PHONE: '1', PERSONAL_TEAM: '1' });
        expect(second.status).toBe(0);
        calls = t.calls();
        expect(prebuilds(calls).map((c) => /NO_APPLE=1$/.test(c))).toEqual([false, true, true]);
        expect(builds(calls)).toHaveLength(3);
    });

    it('tries with Sign in with Apple again when asked to, as after joining the paid program', () => {
        const t = setup();
        t.phone(['--wait-minutes', '0'], { PHONE: '1', PERSONAL_TEAM: '1' });
        const paid = t.phone(['--wait-minutes', '0', '--with-apple-sign-in'], { PHONE: '1' });
        expect(paid.status).toBe(0);
        expect(paid.stdout).not.toMatch(/free/);
        expect(builds(t.calls()).at(-1)).toMatch(/NO_APPLE=$/);
    });

    it('does not hide any other build failure behind the fallback', () => {
        const t = setup();
        const r = t.phone(['--wait-minutes', '0'], { PHONE: '1', BUILD_ERROR: 'Personal development teams do not support the Push Notifications capability.' });
        expect(r.status).toBe(1);
        expect(builds(t.calls())).toHaveLength(1);
    });
});

describe('the auto-updater', () => {
    it('puts a new origin/main on the phone once, then waits for a newer commit', () => {
        const t = setup();
        expect(t.update({ PHONE: '1' }).status).toBe(0);
        expect(t.calls().filter((c) => /install app/.test(c))).toHaveLength(1);
        expect(t.update({ PHONE: '1' }).status).toBe(0);
        expect(t.calls().filter((c) => /install app/.test(c))).toHaveLength(1);
        expect(fs.readFileSync(path.join(t.out, 'auto-update.log'), 'utf8')).toContain(`installed ${t.revision}`);
    });

    it('does not count a missing phone as a failure, and does not retry a failed commit', () => {
        const t = setup();
        t.update({ PHONE: '' });
        expect(fs.existsSync(path.join(t.out, 'auto-update-failed'))).toBe(false);
        t.update({ PHONE: '1', BUILD_ERROR: 'boom' });
        expect(fs.readFileSync(path.join(t.out, 'auto-update-failed'), 'utf8')).toBe(t.revision);
        const builds = () => t.calls().filter((c) => /^xcodebuild .* build \|/.test(c)).length;
        const before = builds();
        t.update({ PHONE: '1' });
        expect(builds()).toBe(before);
    });
});
