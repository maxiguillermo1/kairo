#!/usr/bin/env node
/**
 * PostToolUse hook: lint the file Claude just edited and feed ESLint errors back (exit 2).
 * ESLint holds Kairo's mechanical invariants (storage facade, local date keys, logger),
 * so a violation surfaces on the edit that caused it instead of at the end of the task.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectDir = process.env.CLAUDE_PROJECT_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

let filePath;
try {
  filePath = JSON.parse(fs.readFileSync(0, 'utf8'))?.tool_input?.file_path;
} catch {
  process.exit(0);
}
if (typeof filePath !== 'string' || !/\.(?:js|jsx|mjs|cjs)$/.test(filePath)) process.exit(0);

const absolute = path.resolve(projectDir, filePath);
const relative = path.relative(projectDir, absolute);
if (relative.startsWith('..') || relative.split(path.sep).includes('node_modules')) process.exit(0);

const eslint = path.join(projectDir, 'node_modules', '.bin', 'eslint');
if (!fs.existsSync(eslint) || !fs.existsSync(absolute)) process.exit(0);

const result = spawnSync(eslint, ['--quiet', '--no-warn-ignored', relative], { cwd: projectDir, encoding: 'utf8' });
if (result.status === 0) process.exit(0);

process.stderr.write(
  `ESLint errors in ${relative}. These rules encode Kairo invariants (see CLAUDE.md). Fix the code; do not disable the rule.\n` +
    (result.stdout || '') +
    (result.stderr || ''),
);
process.exit(2);
