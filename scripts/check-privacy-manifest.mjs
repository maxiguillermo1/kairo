#!/usr/bin/env node
/**
 * Gate 4. Fails when the privacy manifest inside the built app says anything app.config.js doesn't.
 *
 *   node scripts/check-privacy-manifest.mjs <declared PrivacyInfo.xcprivacy> <built PrivacyInfo.xcprivacy>
 *
 * The declared file is the one `expo prebuild` writes from app.config.js, copied before `pod install`
 * can change it. The built file is the one inside Kairo.app. The iOS build workflow runs this.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const plist = require('@expo/plist').default;
const { manifestDifferences } = require('./lib/privacyManifest.js');

/** Xcode may copy a plist as binary. On macOS plutil reads either form. */
function readManifest(file) {
    const xml = process.platform === 'darwin'
        ? execFileSync('plutil', ['-convert', 'xml1', '-o', '-', file], { encoding: 'utf8' })
        : readFileSync(file, 'utf8');
    return plist.parse(xml);
}

const [declaredFile, builtFile] = process.argv.slice(2);
if (!declaredFile || !builtFile) {
    console.error('usage: node scripts/check-privacy-manifest.mjs <declared.xcprivacy> <built.xcprivacy>');
    process.exit(2);
}
const differences = manifestDifferences(readManifest(declaredFile), readManifest(builtFile));
if (differences.length > 0) {
    console.error(`check-privacy-manifest: the built manifest differs from app.config.js\n${differences.map((line) => `  ${line}`).join('\n')}`);
    process.exit(1);
}
console.log('check-privacy-manifest: OK (the built manifest declares exactly what app.config.js declares)');
