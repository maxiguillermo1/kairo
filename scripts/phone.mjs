#!/usr/bin/env node
/**
 * Puts Kairo on the iPhone Xcode can see (cable, or paired over Wi-Fi) and opens it. Gate 3.
 *
 *   npm run phone                                  # the committed HEAD of this checkout
 *   npm run phone -- --revision origin/main        # what the auto-updater installs
 *   npm run phone -- --wait-minutes 0              # give up at once when no phone is there
 *   npm run phone -- --with-apple-sign-in          # after moving from a free signing team to the paid one
 *
 * The method is Media Vault's `scripts/ios/phone.sh`. It builds the committed revision in a copy
 * beside this checkout (`../kairo-phone`, or KAIRO_PHONE_WORKTREE), so the working tree here is never
 * touched. That copy belongs to the script: anything changed in it is overwritten. The build is Release with the JavaScript inside, so Kairo opens with no Mac or Metro
 * running, and its data stays on the phone across updates. Before installing, it copies the app's
 * launch log off the phone (src/perf/launchLog.js). After opening, it waits for this launch's line
 * and prints how long Today took to draw.
 *
 * Exit codes: 0 installed and opened, 3 no phone (not a failure; the updater tries again), 1 failed.
 * Output lands in .tmp-phone/ here. macOS with Xcode only.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { phoneFromDestinations, teamFromSubject, parseLaunchLines, summarizeLaunches, buildProblem, isPersonalTeamRefusal } = require('./lib/phone.js');

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const BUNDLE_ID = 'com.maxiguillermo.kairo';
const out = path.join(root, '.tmp-phone');
const worktree = path.resolve(process.env.KAIRO_PHONE_WORKTREE ?? path.join(root, '..', 'kairo-phone'));

const args = process.argv.slice(2);
const option = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i === -1 ? fallback : args[i + 1];
};
const ref = option('revision', 'HEAD');
const waitMinutes = Number(option('wait-minutes', '10'));

const say = (message) => process.stdout.write(`\n== ${message}\n`);
const stop = (message, code = 1) => {
    process.stdout.write(`\nSTOPPED: ${message}\n`);
    process.exit(code);
};
const run = (cmd, cmdArgs, opts = {}) => execFileSync(cmd, cmdArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });
const step = (cmd, cmdArgs, logName, opts = {}) => {
    const logPath = path.join(out, logName);
    const fd = fs.openSync(logPath, 'w');
    const r = spawnSync(cmd, cmdArgs, { stdio: ['ignore', fd, fd], ...opts });
    fs.closeSync(fd);
    return { ok: r.status === 0, log: fs.readFileSync(logPath, 'utf8'), logPath };
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** A long step: its output goes to a log, and a line each minute says it is still going. */
const longStep = (cmd, cmdArgs, logName, opts = {}) => new Promise((resolve) => {
    const logPath = path.join(out, logName);
    const fd = fs.openSync(logPath, 'w');
    const started = Date.now();
    const tick = setInterval(() => process.stdout.write(`  still working, ${Math.round((Date.now() - started) / 60_000)} min so far\n`), Number(process.env.KAIRO_PHONE_TICK_MS) || 60_000);
    const done = (ok) => {
        clearInterval(tick);
        fs.closeSync(fd);
        resolve({ ok, log: fs.readFileSync(logPath, 'utf8'), logPath });
    };
    const child = spawn(cmd, cmdArgs, { stdio: ['ignore', fd, fd], ...opts });
    child.on('error', (error) => {
        fs.writeSync(fd, `${cmd} could not start: ${error.message}\n`);
        done(false);
    });
    child.on('close', (code) => done(code === 0));
});

if (process.platform !== 'darwin') stop('this needs a Mac with Xcode. A Linux or cloud session cannot reach an iPhone.');
if (/\s/.test(root) || /\s/.test(worktree)) stop('the repo path or the phone copy path contains spaces, which the iOS build refuses.');
if (!Number.isFinite(waitMinutes) || waitMinutes < 0) stop('--wait-minutes needs a number, 0 or more');
fs.mkdirSync(out, { recursive: true });

let revision;
try {
    revision = run('git', ['-C', root, 'rev-parse', '--short', `${ref}^{commit}`]).trim();
} catch {
    stop(`no commit called ${ref} here`);
}
const env = { ...process.env, APP_VARIANT: 'production', KAIRO_LAUNCH_LOG: '1', KAIRO_REVISION: revision };

say(`Kairo ${revision} in ${worktree}`);
if (!fs.existsSync(path.join(worktree, '.git'))) {
    run('git', ['-C', root, 'worktree', 'add', '--detach', worktree, revision]);
} else {
    // The copy belongs to this script, so a file a build step changed there is overwritten.
    run('git', ['-C', worktree, 'checkout', '--quiet', '--force', '--detach', revision]);
}
// Sync settings for this build, if this checkout has any. Copied by name, never printed.
for (const name of fs.readdirSync(root)) {
    if (/^\.env(\..+)?$/.test(name) && !name.endsWith('.example') && fs.statSync(path.join(root, name)).isFile()) {
        fs.copyFileSync(path.join(root, name), path.join(worktree, name));
    }
}

const workspace = path.join(worktree, 'ios', 'Kairo.xcworkspace');
const findPhone = () => {
    if (!fs.existsSync(workspace)) return { phone: null, ineligible: [] };
    const r = spawnSync('xcodebuild', ['-workspace', workspace, '-scheme', 'Kairo', '-showdestinations'], { encoding: 'utf8' });
    return phoneFromDestinations(r.stdout ?? '');
};

// The copy needs its iOS project before Xcode can list run destinations for it.
const lockStamp = path.join(worktree, '.tmp-phone-build', 'package-lock.sha');
fs.mkdirSync(path.dirname(lockStamp), { recursive: true });
const lockSha = run('git', ['-C', worktree, 'rev-parse', 'HEAD:package-lock.json']).trim();
if (!fs.existsSync(path.join(worktree, 'node_modules')) || (fs.existsSync(lockStamp) ? fs.readFileSync(lockStamp, 'utf8') : '') !== lockSha) {
    say('Installing packages in the phone copy (a few minutes when they change)');
    const r = await longStep('npm', ['ci'], 'npm-ci.log', { cwd: worktree, env });
    if (!r.ok) stop(`npm ci failed. Log: ${r.logPath}`);
    fs.writeFileSync(lockStamp, lockSha);
}

say('Looking for the iPhone');
let found = findPhone();
const deadline = Date.now() + waitMinutes * 60_000;
while (!found.phone && fs.existsSync(workspace) && Date.now() < deadline) {
    for (const p of found.ineligible) process.stdout.write(`${p.name} is connected but Xcode can't run on it: ${p.error ?? 'no reason given'}\n`);
    process.stdout.write('No iPhone yet. Plug it in and unlock it (tap Trust if asked), or pair it over Wi-Fi in Xcode.\n');
    await sleep(10_000);
    found = findPhone();
}
if (!found.phone && fs.existsSync(workspace)) stop(`Xcode sees no iPhone${waitMinutes ? ` after ${waitMinutes} minutes` : ''}.`, 3);

if (spawnSync('pod', ['--version'], { stdio: 'ignore' }).status !== 0) stop('CocoaPods is not installed. Run: brew install cocoapods, then run this again.');
// A free personal signing team cannot sign Sign in with Apple. Once a build has met that, this copy
// remembers it and builds without the entitlement (app.config.js), for this iPhone only.
const personalTeamMark = path.join(worktree, '.tmp-phone-build', 'personal-team');
if (args.includes('--with-apple-sign-in')) fs.rmSync(personalTeamMark, { force: true });
let personalTeam = fs.existsSync(personalTeamMark);
const buildEnv = () => (personalTeam ? { ...env, KAIRO_NO_APPLE_SIGN_IN: '1' } : env);
let r;
async function generateProject() {
    say(`Generating the iOS project${personalTeam ? ' without Sign in with Apple (free signing team)' : ''}`);
    r = await longStep('npx', ['expo', 'prebuild', '--platform', 'ios', '--no-install'], 'prebuild.log', { cwd: worktree, env: buildEnv() });
    if (!r.ok) stop(`expo prebuild failed. Log: ${r.logPath}`);
    r = await longStep('pod', ['install'], 'pod-install.log', { cwd: path.join(worktree, 'ios'), env: buildEnv() });
    if (!r.ok) stop(`pod install failed. Log: ${r.logPath}`);
}
await generateProject();

if (!found.phone) {
    say('Looking for the iPhone');
    found = findPhone();
    while (!found.phone && Date.now() < deadline) {
        process.stdout.write('No iPhone yet. Plug it in and unlock it (tap Trust if asked), or pair it over Wi-Fi in Xcode.\n');
        await sleep(10_000);
        found = findPhone();
    }
    if (!found.phone) stop('Xcode sees no iPhone.', 3);
}
const phone = found.phone;
process.stdout.write(`Found ${phone.name} (${phone.id})\n`);

say('Copying the launch log off the iPhone');
const runDir = path.join(out, revision);
fs.mkdirSync(runDir, { recursive: true });
const copyLog = (dest) => spawnSync('xcrun', ['devicectl', 'device', 'copy', 'from', '--device', phone.id, '--domain-type', 'appDataContainer', '--domain-identifier', BUNDLE_ID, '--source', 'Documents/launch-log.jsonl', '--destination', dest], { stdio: 'ignore' }).status === 0;
const before = path.join(runDir, `launch-log-before-${Date.now()}.jsonl`);
process.stdout.write(copyLog(before) ? `Saved ${path.relative(root, before)}\n` : 'No log yet (fine before the first phone build).\n');

say('Building and signing for the iPhone (ten minutes or more the first time)');
let team = process.env.KAIRO_APPLE_TEAM_ID ?? null;
if (!team) {
    const cert = spawnSync('sh', ['-c', 'security find-certificate -c "Apple Development" -p | openssl x509 -noout -subject'], { encoding: 'utf8' });
    team = teamFromSubject(cert.stdout ?? '');
}
if (!team) stop('no Apple Development certificate on this Mac. Add your Apple ID in Xcode → Settings → Accounts, then run this again.');
const derived = path.join(worktree, '.tmp-phone-build');
const build = () => longStep('xcodebuild', [
    '-workspace', workspace, '-scheme', 'Kairo', '-configuration', 'Release',
    '-destination', `id=${phone.id}`, '-derivedDataPath', derived,
    '-allowProvisioningUpdates', '-allowProvisioningDeviceRegistration',
    `DEVELOPMENT_TEAM=${team}`, 'CODE_SIGN_STYLE=Automatic', 'build',
], 'xcodebuild.log', { cwd: worktree, env: buildEnv() });
r = await build();
if (!r.log.includes('BUILD SUCCEEDED') && !personalTeam && isPersonalTeamRefusal(r.log)) {
    process.stdout.write('\nYour signing team is a free personal team, which cannot sign Sign in with Apple.\nBuilding Kairo for this iPhone without it. Everything else is the same; signing in with Apple needs the paid Apple Developer Program.\n');
    personalTeam = true;
    fs.writeFileSync(personalTeamMark, `${new Date().toISOString()}\n`);
    await generateProject();
    say('Building and signing again');
    r = await build();
}
if (!r.ok || !r.log.includes('BUILD SUCCEEDED')) {
    const errors = r.log.split('\n').filter((l) => /error:/.test(l)).slice(0, 12).join('\n');
    if (errors) process.stdout.write(`${errors}\n`);
    stop(`${buildProblem(r.log) ?? 'the build failed.'} Full log: ${r.logPath}`);
}
const app = path.join(derived, 'Build', 'Products', 'Release-iphoneos', 'Kairo.app');
if (!fs.existsSync(path.join(app, 'main.jsbundle'))) stop(`the build made no Release app with its JavaScript at ${app}`);

say('Installing on the iPhone (your Kairo data stays)');
r = step('xcrun', ['devicectl', 'device', 'install', 'app', '--device', phone.id, app], 'install.log');
if (!r.ok) stop(`${buildProblem(r.log) ?? 'install failed. Unlock the phone, check Developer Mode is on, and run this again.'} Log: ${r.logPath}`);
fs.writeFileSync(path.join(out, 'installed.json'), `${JSON.stringify({ phone: phone.id, name: phone.name, revision, at: new Date().toISOString() }, null, 2)}\n`);

say('Opening Kairo');
const launchRequestedAt = Date.now();
r = step('xcrun', ['devicectl', 'device', 'process', 'launch', '--device', phone.id, BUNDLE_ID], 'launch.log');
if (!r.ok) stop(`installed ${revision}, but it did not open. Unlock the phone and tap Kairo.`, 0);

const after = path.join(runDir, `launch-log-after-${launchRequestedAt}.jsonl`);
let summary = null;
for (let i = 0; i < 20 && !summary?.thisLaunch; i++) {
    await sleep(3000);
    if (copyLog(after)) summary = summarizeLaunches(parseLaunchLines(fs.readFileSync(after, 'utf8')), { revision, launchRequestedAt });
}
const results = { revision, phone: phone.name, launchRequestedAt, ...summary };
fs.writeFileSync(path.join(runDir, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);

process.stdout.write(`\nDONE: Kairo ${revision} is on ${phone.name} and open.\n`);
if (personalTeam) process.stdout.write('Built without Sign in with Apple (free signing team). iOS stops opening such a build after 7 days; run this again to renew it. Once the Mac has the paid team: npm run phone -- --with-apple-sign-in\n');
if (summary?.thisLaunch) {
    const t = summary.thisLaunch;
    process.stdout.write(`Today drew ${t.fromRequestMs} ms after the Mac asked the phone to open Kairo (measured; includes devicectl's own time).\n`);
    const rnTrusted = t.fromReactNativeStartMs !== null && t.fromReactNativeStartMs > 0 && t.fromReactNativeStartMs < t.fromRequestMs;
    if (t.fromReactNativeStartMs !== null && !rnTrusted) process.stdout.write(`React Native's start mark gave ${Math.round(t.fromReactNativeStartMs)} ms, which cannot be right, so it is left out.\n`);
    if (rnTrusted) process.stdout.write(`That is ${Math.round(t.fromReactNativeStartMs)} ms from the JavaScript starting (measured on the phone's clock).\n`);
    const s = summary.revision;
    if (s.count > 1) process.stdout.write(`This revision so far: median ${Math.round(s.medianMs)} ms from the JavaScript start, ${Math.round(s.minMs)} to ${Math.round(s.maxMs)} ms over ${s.count} launches.\n`);
} else {
    process.stdout.write('No launch time came back within a minute. Unlock the phone; the next run copies it.\n');
}
process.stdout.write(`Results: ${path.relative(root, path.join(runDir, 'results.json'))}\n`);
