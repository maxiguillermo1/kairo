#!/usr/bin/env node
/**
 * Ship bar gate 4: every network call has a privacy review (CLAUDE.md: no new network call without
 * one). Scans `src` for the calls the app can make, and fails when one has no row in
 * docs/engineering/NETWORK_CALLS.md, or a row names a call the code no longer makes.
 *
 * A call is a Supabase table, database function or auth method, a fetch, a browser sign-in, Sign in
 * with Apple or a link the app opens. A way out the scan can't name (a WebSocket, a fetch of a URL it
 * can't read) is reported as unreviewed, so it needs a row before it ships.
 *
 * Usage: node scripts/check-network-calls.mjs [--list]   (npm run check:network-calls)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = 'docs/engineering/NETWORK_CALLS.md';

/** The tables the database defines, from the migrations. */
export function databaseTables(migrationsDir = path.join(root, 'supabase/migrations')) {
    const names = new Set();
    for (const file of fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql'))) {
        const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
        for (const match of sql.matchAll(/create table (?:if not exists )?(?:public\.)?([a-z_]+)/gi))
            names.add(match[1].toLowerCase());
    }
    return names;
}

const SOURCE = /\.(js|jsx)$/;
const NOT_APP_CODE = /(\.test\.|__tests__|__mocks__|\/testing\/)/;

function appFiles(dir) {
    const out = [];
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const rel = path.join(dir, entry.name);
        if (entry.isDirectory())
            out.push(...appFiles(rel));
        else if (SOURCE.test(entry.name) && !NOT_APP_CODE.test(rel))
            out.push(rel);
    }
    return out;
}

/** The calls `text` (the file `file`) can make, as `kind:name` keys. */
export function callsIn(file, text, tables) {
    const keys = new Set();
    const add = (key) => keys.add(key);
    for (const match of text.matchAll(/\bfetch\(\s*([`'"])([^`'"]*)\1/g)) {
        const url = match[2];
        const templated = url.match(/^\$\{[^}]+\}\/(.+)$/);
        add(templated ? `fetch:${templated[1]}` : /^https?:\/\//.test(url) ? `fetch:${url}` : 'fetch:unreviewed');
    }
    const fetches = [...text.matchAll(/\bfetch\(/g)].length;
    if (fetches > [...text.matchAll(/\bfetch\(\s*[`'"]/g)].length)
        add('fetch:unreviewed');
    for (const match of text.matchAll(/\.rpc\(\s*'([a-z_]+)'/g))
        add(`rpc:${match[1]}`);
    for (const match of text.matchAll(/\.from\(\s*'([a-z_]+)'\s*\)/g))
        add(`table:${match[1]}`);
    if (file.startsWith(`src${path.sep}cloud${path.sep}`)) {
        for (const match of text.matchAll(/'([a-z_]+)'/g)) {
            if (tables.has(match[1]))
                add(`table:${match[1]}`);
        }
    }
    for (const match of text.matchAll(/\bauth\.([a-zA-Z]+)\(/g))
        add(`auth:${match[1]}`);
    for (const match of text.matchAll(/\b(openAuthSessionAsync|openBrowserAsync)\(/g))
        add(`browser:${match[1]}`);
    if (/\bLinking\.openURL\(/.test(text))
        add('link:openURL');
    if (/\bAppleAuthentication\.signInAsync\(/.test(text))
        add('apple:signInAsync');
    if (/\.channel\(\s*['`]/.test(text))
        add('realtime:unreviewed');
    if (/\.functions\.invoke\(/.test(text))
        add('function:unreviewed');
    if (/\bstorage\.from\(/.test(text))
        add('storage:unreviewed');
    for (const match of text.matchAll(/\b(WebSocket|EventSource|XMLHttpRequest|sendBeacon)\b/g))
        add(`raw:${match[1]}`);
    return keys;
}

/** Every call the app's code can make, with the files that make it. */
export function appCalls() {
    const tables = databaseTables();
    const calls = new Map();
    for (const file of appFiles('src')) {
        for (const key of callsIn(file, fs.readFileSync(path.join(root, file), 'utf8'), tables))
            calls.set(key, [...(calls.get(key) ?? []), file]);
    }
    return calls;
}

/** The calls the doc reviews: the backticked key opening each table row. */
export function reviewedCalls(doc) {
    return new Set([...doc.matchAll(/^\| `([a-z]+:[^`]+)` \|/gm)].map((match) => match[1]));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
    const calls = appCalls();
    if (process.argv.includes('--list')) {
        for (const [key, files] of [...calls].sort())
            console.log(`${key.padEnd(36)} ${files.join(', ')}`);
        process.exit(0);
    }
    const reviewed = reviewedCalls(fs.readFileSync(path.join(root, DOC), 'utf8'));
    const problems = [
        ...[...calls].filter(([key]) => !reviewed.has(key)).map(([key, files]) => `${files.join(', ')}: \`${key}\` has no privacy review in ${DOC}. Add a row: what it sends, when, and why.`),
        ...[...reviewed].filter((key) => !calls.has(key)).map((key) => `${DOC}: \`${key}\` reviews a call the code no longer makes. Remove the row.`),
    ];
    for (const problem of problems)
        console.error(problem);
    console.log(problems.length === 0 ? `check-network-calls: OK (${calls.size} calls reviewed)` : `check-network-calls: ${problems.length} problems`);
    process.exit(problems.length === 0 ? 0 : 1);
}
