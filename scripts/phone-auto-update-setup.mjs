#!/usr/bin/env node
/**
 * Turns the phone auto-updater on or off (scripts/phone-auto-update.mjs).
 *
 *   npm run phone:auto -- --on     # every five minutes, from now and after each login
 *   npm run phone:auto -- --off
 *
 * Run `npm run phone` once by hand first: the updater reuses the phone copy and the pairing it sets up.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { launchAgentPlist } = require('./lib/phone.js');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LABEL = 'com.maxiguillermo.kairo.phone-update';
const plistPath = path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const domain = `gui/${process.getuid?.() ?? ''}`;
const mode = process.argv.includes('--on') ? 'on' : process.argv.includes('--off') ? 'off' : null;

if (process.platform !== 'darwin') {
    process.stdout.write('This turns on a macOS launch agent. Run it on the Mac.\n');
    process.exit(1);
}
if (!mode) {
    process.stdout.write(`Usage: npm run phone:auto -- --on | --off\nNow: ${fs.existsSync(plistPath) ? 'on' : 'off'}\n`);
    process.exit(0);
}

spawnSync('launchctl', ['bootout', `${domain}/${LABEL}`], { stdio: 'ignore' });
if (mode === 'off') {
    fs.rmSync(plistPath, { force: true });
    process.stdout.write('Automatic phone updates are off.\n');
    process.exit(0);
}

fs.mkdirSync(path.dirname(plistPath), { recursive: true });
fs.mkdirSync(path.join(root, '.tmp-phone'), { recursive: true });
// launchd starts with a bare PATH. The Terminal's PATH at setup time is the one npm, pod and Xcode worked with.
const PATH = [...new Set([path.dirname(process.execPath), ...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].filter(Boolean))].join(':');
fs.writeFileSync(plistPath, launchAgentPlist({ label: LABEL, node: process.execPath, script: path.join(root, 'scripts', 'phone-auto-update.mjs'), root, path: PATH }));
const r = spawnSync('launchctl', ['bootstrap', domain, plistPath], { encoding: 'utf8' });
if (r.status !== 0) {
    process.stdout.write(`launchctl could not load it: ${(r.stderr ?? '').trim()}\n`);
    process.exit(1);
}
process.stdout.write('Automatic phone updates are on. Every five minutes, a new commit on GitHub is built and put on the iPhone when it is in reach.\nProgress: .tmp-phone/auto-update.log. Turn off: npm run phone:auto -- --off\n');
