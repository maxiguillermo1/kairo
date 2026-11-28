#!/usr/bin/env node
/**
 * Fails when agent instruction files name an npm script or a repo path that does not exist.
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

const docs = [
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

const SUFFIXES = ['', '.js', '.jsx', '.mjs', '.cjs', '.json', '/index.js'];
const PATH_PREFIX = /^(?:\.\.?\/)*(?:src|scripts|docs|supabase|assets|\.claude|\.cursor|\.github|\.hermes)\//;
const ROOT_FILE = /^[\w.-]+\.(?:md|json|js|cjs|mjs)$/;
const CODE_FILE = /^[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs)$/;

function resolves(candidate, docDir) {
  const clean = candidate.replace(/[#?].*$/, '').replace(/\/$/, '');
  return [root, path.join(root, docDir)].some((base) =>
    SUFFIXES.some((s) => fs.existsSync(path.join(base, clean + s))),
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
      if (/[*{}<>$]/.test(token)) continue;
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

if (problems.length) {
  console.error(`check-agent-docs: ${problems.length} stale reference(s) in ${docs.join(', ')}\n`);
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`check-agent-docs: OK (${docs.length} files)`);
