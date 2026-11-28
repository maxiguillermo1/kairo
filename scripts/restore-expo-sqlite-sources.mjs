#!/usr/bin/env node
/**
 * Restores the SQLite sources that expo-sqlite's podspec copies into node_modules at `pod install`.
 *
 * ExpoSQLite.podspec copies vendor/<sqlite3|sqlcipher>/sqlite3.{c,h} into node_modules/expo-sqlite/ios/
 * because CocoaPods cannot compile sources outside the pod directory. `npm ci` deletes node_modules,
 * so those copies vanish while ios/Pods still points at them, and `expo run:ios` skips `pod install`
 * when the lockfile is unchanged: the build then fails with "cannot find 'exsqlite3_open' in scope".
 * This runs on postinstall and mirrors the podspec's choice of sources. Idempotent.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgDir = path.join(root, 'node_modules', 'expo-sqlite');
if (!fs.existsSync(path.join(pkgDir, 'ios', 'ExpoSQLite.podspec'))) process.exit(0);

let props = {};
try {
  props = JSON.parse(fs.readFileSync(path.join(root, 'ios', 'Podfile.properties.json'), 'utf8'));
} catch {
  /* no generated ios project yet: podspec defaults apply */
}
// The podspec excludes these files when libSQL is used.
if (props['expo.sqlite.useLibSQL'] === 'true') process.exit(0);
const vendor = props['expo.sqlite.useSQLCipher'] === 'true' ? 'sqlcipher' : 'sqlite3';

let copied = 0;
for (const file of ['sqlite3.c', 'sqlite3.h']) {
  const from = path.join(pkgDir, 'vendor', vendor, file);
  const to = path.join(pkgDir, 'ios', file);
  const same = fs.existsSync(to) && fs.readFileSync(to).equals(fs.readFileSync(from));
  if (!same) {
    fs.copyFileSync(from, to);
    copied += 1;
  }
}
if (copied > 0) console.log(`restore-expo-sqlite-sources: restored ${copied} file(s) from vendor/${vendor}`);
