#!/usr/bin/env node
/**
 * Cold-launch harness for ship-bar gate 3 (docs/engineering/SHIP_BAR.md).
 *
 * Usage: npm run measure:launch [-- --runs N] [-- --tab calendar|journal]
 *
 * Each run terminates Kairo in the booted Simulator, launches it, and polls screenshots until
 * the Today screen is drawn (is_today.py). The time includes one screenshot, BMP conversion and
 * detector pass per poll, so it overstates launch by up to one poll interval. That is the same
 * method as the November Release measurements, so the numbers stay comparable.
 *
 * With --tab, each run then taps the tab and times until it is drawn (is_tab.py). Tapping clicks
 * the Simulator window, so it needs KAIRO_SIM_ORIGIN="x,y": the screen point of the device's
 * top-left corner. blank_run.py and fling.swift are the Journal blank-frame check, run by hand.
 *
 * Needs the Release build installed: a Debug build has no embedded bundle and waits on Metro.
 * Frames and results.json land in .tmp-release-measure/, which git ignores.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const BUNDLE_ID = 'com.maxiguillermo.kairo';
const TIMEOUT_MS = 60_000;
const TAB_X = { calendar: 132, journal: 269 };
const TAB_Y = 803;

const fail = (message) => {
  process.stderr.write(`measure-launch: ${message}\n`);
  process.exit(1);
};

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const runs = Number(option('runs', '3'));
const tab = option('tab', null);
if (!Number.isInteger(runs) || runs < 1) fail('--runs needs a positive whole number');
if (tab !== null && !(tab in TAB_X)) fail('--tab is calendar or journal');
const origin = tab ? (process.env.KAIRO_SIM_ORIGIN ?? '').split(',').map(Number) : null;
if (tab && (origin.length !== 2 || origin.some((n) => !Number.isFinite(n)))) {
  fail('--tab needs KAIRO_SIM_ORIGIN="x,y", the screen point of the device top-left in the Simulator window');
}

const run = (cmd, cmdArgs) => execFileSync(cmd, cmdArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const quiet = (cmd, cmdArgs) => spawnSync(cmd, cmdArgs, { stdio: 'ignore' }).status === 0;

const booted = Object.entries(JSON.parse(run('xcrun', ['simctl', 'list', 'devices', 'booted', '-j'])).devices)
  .flatMap(([runtime, list]) => list.map((d) => ({ ...d, runtime })))
  .filter((d) => d.state === 'Booted');
if (booted.length !== 1) fail(`boot exactly one Simulator (found ${booted.length})`);
const device = booted[0];
const ios = device.runtime.replace(/^.*iOS-/, '').replace(/-/g, '.');

let appPath;
try {
  appPath = run('xcrun', ['simctl', 'get_app_container', 'booted', BUNDLE_ID, 'app']).trim();
} catch {
  fail(`${BUNDLE_ID} is not installed in the booted Simulator`);
}
if (!fs.existsSync(path.join(appPath, 'main.jsbundle'))) {
  fail('the installed build has no main.jsbundle, so it is a Debug build. Install a Release build first');
}

// The detectors read light-mode pixels.
quiet('xcrun', ['simctl', 'ui', 'booted', 'appearance', 'light']);

const outRoot = path.join(root, '.tmp-release-measure', new Date().toISOString().replace(/[:.]/g, '-'));

function waitFor(dir, detector, detectorArgs) {
  const t0 = Date.now();
  const png = path.join(dir, 'frame.png');
  const bmp = path.join(dir, 'frame.bmp');
  while (Date.now() - t0 < TIMEOUT_MS) {
    quiet('xcrun', ['simctl', 'io', 'booted', 'screenshot', png]);
    quiet('sips', ['-s', 'format', 'bmp', png, '--out', bmp]);
    if (quiet('python3', ['-I', path.join(here, detector), ...detectorArgs, bmp])) return null;
  }
  return 'TIMEOUT';
}

function timed(dir, start, detector, detectorArgs) {
  fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  start();
  const err = waitFor(dir, detector, detectorArgs);
  return err ? null : Math.round((Date.now() - t0) / 10) / 100;
}

function tap(x, y) {
  quiet('osascript', [
    '-e', 'tell application "Simulator" to activate',
    '-e', `tell application "System Events" to tell process "Simulator" to click at {${origin[0] + x}, ${origin[1] + y}}`,
  ]);
}

const results = [];
for (let i = 1; i <= runs; i += 1) {
  quiet('xcrun', ['simctl', 'terminate', 'booted', BUNDLE_ID]);
  // Same settle time as the November runs, so the process is gone before the clock starts.
  spawnSync('sleep', ['1']);
  const launch = timed(path.join(outRoot, `run-${i}`), () => quiet('xcrun', ['simctl', 'launch', 'booted', BUNDLE_ID]), 'is_today.py', []);
  const row = { run: i, coldLaunchToTodaySeconds: launch };
  if (tab && launch !== null) {
    row[`tapTo${tab[0].toUpperCase()}${tab.slice(1)}Seconds`] = timed(
      path.join(outRoot, `run-${i}-${tab}`),
      () => tap(TAB_X[tab], TAB_Y),
      'is_tab.py',
      [tab],
    );
  }
  results.push(row);
  process.stdout.write(`run ${i}: ${JSON.stringify(row)}\n`);
}

const times = results.map((r) => r.coldLaunchToTodaySeconds).filter((t) => t !== null).sort((a, b) => a - b);
const median = times.length ? (times.length % 2 ? times[(times.length - 1) / 2] : (times[times.length / 2 - 1] + times[times.length / 2]) / 2) : null;
const summary = {
  device: device.name,
  ios,
  build: 'Release (main.jsbundle embedded)',
  runs: results,
  medianSeconds: median,
  rangeSeconds: times.length ? [times[0], times[times.length - 1]] : null,
  timeouts: results.length - times.length,
};
fs.writeFileSync(path.join(outRoot, 'results.json'), `${JSON.stringify(summary, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(summary, null, 2)}\nframes: ${path.relative(root, outRoot)}\n`);
if (summary.timeouts) process.exit(1);
