#!/usr/bin/env node
/**
 * Keeps the iPhone on the newest Kairo on GitHub. launchd runs it every five minutes once
 * `npm run phone:auto -- --on` has turned it on (scripts/phone-auto-update-setup.mjs). Media Vault's
 * scripts/auto-update.sh is the model.
 *
 * It fetches origin/main into this checkout's refs (the working tree here is never touched). When
 * that commit is not on the phone yet, it runs `npm run phone -- --revision origin/main` with no
 * waiting. No phone in reach is not a failure: the next run tries again. A commit that fails to build
 * is not tried again until a newer one lands. A notification says when the phone was updated or an
 * update failed. Log: .tmp-phone/auto-update.log.
 *
 * It builds and runs whatever is on origin/main, including npm install scripts, so only turn it on
 * for a repository whose pushes you trust.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { nextUpdateStep } = require('./lib/phone.js');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, '.tmp-phone');
const LOG = path.join(out, 'auto-update.log');
const FAILED = path.join(out, 'auto-update-failed');
const LOCK = path.join(out, 'auto-update.lock');
const WAITING = path.join(out, 'auto-update-waiting');
fs.mkdirSync(out, { recursive: true });

const log = (message) => fs.appendFileSync(LOG, `${new Date().toISOString()} ${message}\n`);
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null);
const notify = (message) => {
    if (process.platform === 'darwin') spawnSync('osascript', ['-e', `display notification ${JSON.stringify(message)} with title "Kairo"`], { stdio: 'ignore' });
};
const alive = (pid) => {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
};

if (fs.existsSync(LOG) && fs.statSync(LOG).size > 256 * 1024) {
    fs.writeFileSync(LOG, fs.readFileSync(LOG, 'utf8').split('\n').slice(-400).join('\n'));
}

const fetched = spawnSync('git', ['-C', root, 'fetch', '--quiet', 'origin', 'main'], { encoding: 'utf8' });
if (fetched.status !== 0) {
    log(`fetch from origin failed: ${(fetched.stderr ?? '').trim().split('\n')[0]}`);
    process.exit(0);
}
const target = spawnSync('git', ['-C', root, 'rev-parse', '--short', 'origin/main'], { encoding: 'utf8' }).stdout?.trim() || null;
let installed = null;
try {
    installed = JSON.parse(read(path.join(out, 'installed.json')) ?? 'null')?.revision ?? null;
} catch {
    installed = null;
}
const lockPid = Number(read(LOCK));
const decision = nextUpdateStep({ target, installed, failed: read(FAILED), busy: Number.isInteger(lockPid) && lockPid > 0 && alive(lockPid) });
if (decision !== 'update') process.exit(0);

fs.writeFileSync(LOCK, String(process.pid));
try {
    const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'phone.mjs'), '--revision', 'origin/main', '--wait-minutes', '0'], { cwd: root, encoding: 'utf8' });
    const tail = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-6).join(' | ');
    if (r.status === 0) {
        fs.rmSync(FAILED, { force: true });
        log(`installed ${target}. ${tail}`);
        notify(`The iPhone has Kairo ${target}.`);
    } else if (r.status === 3) {
        if (read(WAITING) !== target) log(`${target} waits for the iPhone. ${tail}`);
        fs.writeFileSync(WAITING, target);
    } else {
        fs.writeFileSync(FAILED, target);
        log(`${target} did not build or install. ${tail}`);
        notify(`Kairo ${target} could not be put on the iPhone. Details: .tmp-phone/auto-update.log`);
    }
} finally {
    fs.rmSync(LOCK, { force: true });
}
