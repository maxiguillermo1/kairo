/**
 * @fileoverview The open source notices the app must carry. The MIT and ISC licenses ask that their
 * copyright and permission notice go with every copy, and the app's JavaScript bundle is a copy. The
 * packages come from the bundles' source maps, so the list is what ships, not what is installed.
 * Audit row 70.
 */
const fs = require('fs');
const path = require('path');

/** Licenses whose notice the app can carry as written. Anything else needs a decision first. */
const ALLOWED = new Set(['MIT', 'ISC', '0BSD', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'Unlicense', 'CC0-1.0', 'BlueOak-1.0.0']);

/**
 * Packages split out of a repository that keeps one license file at its root ship without one of
 * their own. Each maps to the installed package that carries that root's license file.
 */
const FAMILY_LICENSE = [
    ['@react-native/', 'node_modules/react-native'],
    ['@supabase/', 'node_modules/@supabase/auth-js'],
    ['@expo/', 'node_modules/expo'],
];

/**
 * The package folders, relative to the project, that a source map's sources come from. A source
 * reads `/node_modules/expo/node_modules/@expo/cli/build/require.js`, so a nested copy keeps its
 * own folder.
 */
function packageDirsFromSources(sources) {
    const dirs = new Set();
    for (const source of sources) {
        const first = source.indexOf('node_modules/');
        if (first < 0)
            continue;
        const last = source.lastIndexOf('node_modules/');
        const parts = source.slice(last + 'node_modules/'.length).split('/');
        const name = parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
        dirs.add(`${source.slice(first, last)}node_modules/${name}`);
    }
    return [...dirs].sort();
}

function readFirst(dir, pattern) {
    if (!fs.existsSync(dir))
        return null;
    const file = fs.readdirSync(dir).sort().find((name) => pattern.test(name));
    return file ? fs.readFileSync(path.join(dir, file), 'utf8').trim() : null;
}
const readLicense = (dir) => readFirst(dir, /^(licen[cs]e|copying)(\.(md|txt))?$/i);
/** Apache-2.0 asks that a package's NOTICE file travel with it too. */
const readNotice = (dir) => readFirst(dir, /^notice(\.(md|txt))?$/i);

function declaredLicense(pkg) {
    const license = pkg.license ?? pkg.licenses;
    if (typeof license === 'string')
        return license;
    if (Array.isArray(license))
        return license.map((l) => (typeof l === 'string' ? l : l.type)).join(' OR ');
    return license?.type ?? null;
}

/**
 * One notice per shipped package, sorted by name: `{ name, license, text }`. Throws, naming every
 * package at fault, when a license is outside the allowed set or has no text to carry.
 */
function noticesFor(root, packageDirs) {
    const problems = [];
    const notices = new Map();
    for (const dir of packageDirs) {
        const pkg = JSON.parse(fs.readFileSync(path.join(root, dir, 'package.json'), 'utf8'));
        const license = declaredLicense(pkg);
        if (!ALLOWED.has(license)) {
            problems.push(`${pkg.name}: license ${license ?? 'missing'} is not one the app can carry as written`);
            continue;
        }
        const family = FAMILY_LICENSE.find(([prefix]) => pkg.name.startsWith(prefix));
        const text = readLicense(path.join(root, dir)) ?? (family ? readLicense(path.join(root, family[1])) : null);
        if (!text) {
            problems.push(`${pkg.name}: no license text in the package, and no family to take it from`);
            continue;
        }
        const notice = readNotice(path.join(root, dir));
        notices.set(pkg.name, { name: pkg.name, license, text: notice ? `${text}\n\n${notice}` : text });
    }
    if (problems.length > 0)
        throw new Error(`Third-party notices:\n${problems.join('\n')}`);
    return [...notices.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * What differs between the notices the app carries and the ones the shipped packages need. With
 * every platform's map at hand the lists must match; with fewer, the carried list must cover them.
 */
function noticeDrift(carried, needed, { allPlatforms }) {
    const byName = new Map(carried.map((n) => [n.name, n]));
    const neededNames = new Set(needed.map((n) => n.name));
    const drift = [];
    for (const notice of needed) {
        const have = byName.get(notice.name);
        if (!have)
            drift.push(`${notice.name}: ships without a notice`);
        else if (have.license !== notice.license || have.text !== notice.text)
            drift.push(`${notice.name}: notice differs from the package's license`);
    }
    if (allPlatforms) {
        for (const notice of carried) {
            if (!neededNames.has(notice.name))
                drift.push(`${notice.name}: no longer ships`);
        }
    }
    return drift;
}

module.exports = { ALLOWED, FAMILY_LICENSE, noticeDrift, noticesFor, packageDirsFromSources };
