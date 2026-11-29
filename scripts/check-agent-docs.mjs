#!/usr/bin/env node
/**
 * Fails when a tracked doc names an npm script or a repo path that does not exist, or a path on
 * one person's machine.
 * Agents follow these files literally, so a stale command or path sends them the wrong way
 * (the TypeScript-to-JavaScript migration left `npm run typecheck` and many `.ts` paths behind).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const listDir = (dir, ext) =>
  fs.existsSync(path.join(root, dir))
    ? fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith(ext)).map((f) => path.join(dir, f))
    : [];

const agentDocs = [
  'CLAUDE.md',
  'docs/AGENTS.md',
  ...listDir('.cursor/rules', '.mdc'),
  ...listDir('.claude/rules', '.md'),
].filter((f) => fs.existsSync(path.join(root, f)));

const scripts = new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts));
const tracked = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
  .split('\n')
  .filter(Boolean);
const basenames = new Set(tracked.map((f) => path.basename(f)));
// Resolve against git's file list, not the disk: macOS matches paths case-insensitively, so
// `src/app` would find `src/App.jsx` here and then fail on Linux CI.
const known = new Set(tracked);
for (const f of tracked) {
  for (let d = path.posix.dirname(f); d !== '.'; d = path.posix.dirname(d)) known.add(d);
}

// Dated records describe the repo as it was, so they keep the commands and paths they recorded.
const HISTORICAL = new Set(['CHANGELOG.md', 'docs/CHANGELOG.md', 'docs/engineering/AUDIT_2026-11.md']);
const allDocs = tracked.filter(
  (f) => /\.mdc?$/.test(f) && !f.startsWith('node_modules/') && !HISTORICAL.has(f) && fs.existsSync(path.join(root, f)),
);
const docs = [...new Set([...agentDocs, ...allDocs])];

const SUFFIXES = ['', '.js', '.jsx', '.mjs', '.cjs', '.json', '/index.js'];
const PATH_PREFIX = /^(?:\.\.?\/)*(?:src|scripts|docs|supabase|assets|\.claude|\.cursor|\.github|\.hermes)\//;
const ROOT_FILE = /^[\w.-]+\.(?:md|json|js|cjs|mjs)$/;
const CODE_FILE = /^[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs)$/;

// A path git ignores is a local-only file (e.g. .cursor/mcp.json), so a doc may name it.
const isIgnored = (p) => {
  try {
    execFileSync('git', ['check-ignore', '-q', p], { cwd: root });
    return true;
  } catch {
    return false;
  }
};

function resolves(candidate, docDir) {
  const clean = candidate.replace(/[#?].*$/, '').replace(/\/$/, '');
  return (
    ['', docDir].some((base) => SUFFIXES.some((s) => known.has(path.posix.normalize(path.posix.join(base, clean + s))))) ||
    isIgnored(path.relative(root, path.resolve(root, docDir, clean)))
  );
}

const problems = [];
for (const doc of docs) {
  const docDir = path.dirname(doc);
  const lines = fs.readFileSync(path.join(root, doc), 'utf8').split('\n');
  lines.forEach((line, i) => {
    const where = `${doc}:${i + 1}`;
    for (const [, name] of line.matchAll(/\bnpm run ([\w:.-]+)/g)) {
      if (!scripts.has(name)) problems.push(`${where}  unknown npm script: npm run ${name}`);
    }
    if (/\bnpm test\b/.test(line) && !scripts.has('test')) problems.push(`${where}  unknown npm script: npm test`);

    const tokens = [
      ...[...line.matchAll(/`([^`]+)`/g)].flatMap((m) => m[1].trim().split(/\s+/)),
      ...[...line.matchAll(/\]\((?!https?:|mailto:|#)([^)\s]+)\)/g)].map((m) => m[1]),
    ];
    for (const token of tokens) {
      if (/^\/(?:Users|home)\/[^/]+/.test(token)) {
        problems.push(`${where}  machine-specific path: ${token}`);
        continue;
      }
      if (/[*{}<>$…]/.test(token)) continue;
      if (PATH_PREFIX.test(token) || (ROOT_FILE.test(token) && !token.includes('/'))) {
        if (ROOT_FILE.test(token) && !PATH_PREFIX.test(token) && !resolves(token, docDir) && !basenames.has(token)) {
          problems.push(`${where}  missing file: ${token}`);
        } else if (PATH_PREFIX.test(token) && !resolves(token, docDir)) {
          problems.push(`${where}  missing path: ${token}`);
        }
      } else if (CODE_FILE.test(token) && !basenames.has(token)) {
        problems.push(`${where}  no file named: ${token}`);
      }
    }
  });
}

// The next migration author reads the schema versions from DATA_CONTRACT, so they must match the code.
const CONTRACT = 'src/data/DATA_CONTRACT.md';
const versionConstants = new Map();
for (const file of ['src/data/persistence/schemaConstants.js', 'src/data/persistence/sqlite/schemaConstants.js']) {
  for (const [, name, value] of fs.readFileSync(path.join(root, file), 'utf8').matchAll(/export const (\w+) = (\d+);/g)) {
    versionConstants.set(name, { value: Number(value), file });
  }
}
fs.readFileSync(path.join(root, CONTRACT), 'utf8').split('\n').forEach((line, i) => {
  for (const [, name, stated] of line.matchAll(/`(\w+)`\s*=\s*\*\*(\d+)\*\*/g)) {
    const actual = versionConstants.get(name);
    if (actual && actual.value !== Number(stated)) {
      problems.push(`${CONTRACT}:${i + 1}  ${name} is ${actual.value} in ${actual.file}, contract says ${stated}`);
    }
  }
});

if (problems.length) {
  console.error(`check-agent-docs: ${problems.length} stale reference(s) across ${docs.length} docs and ${CONTRACT}\n`);
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`check-agent-docs: OK (${docs.length} files)`);
