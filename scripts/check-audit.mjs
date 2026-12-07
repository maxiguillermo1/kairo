#!/usr/bin/env node
/**
 * Release gate. Fails when npm audit reports a moderate or worse advisory in production
 * dependencies that no reviewed exception covers, when an exception is past its review date, or
 * when an exception covers an advisory the audit no longer reports.
 *
 *   npm run audit:prod
 *
 * Exceptions live in scripts/audit-exceptions.json, each with the reason it doesn't reach users and
 * a date to look again.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { auditFindings } = require('./lib/auditFindings.js');

const run = spawnSync('npm', ['audit', '--omit=dev', '--json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
let report;
try {
    report = JSON.parse(run.stdout);
}
catch {
    console.error(`check-audit: npm audit gave no report (exit ${run.status})\n${run.stderr}`);
    process.exit(2);
}
if (report.error) {
    console.error(`check-audit: npm audit failed: ${report.error.summary ?? JSON.stringify(report.error)}`);
    process.exit(2);
}

const exceptions = JSON.parse(readFileSync(new URL('./audit-exceptions.json', import.meta.url), 'utf8'));
const today = new Date().toLocaleDateString('en-CA');
const { blocking, expired, unused } = auditFindings(report, exceptions, today);

for (const advisory of blocking)
    console.error(`check-audit: ${advisory.severity} ${advisory.id} in ${advisory.package} ${advisory.range}: ${advisory.title}`);
for (const exception of expired)
    console.error(`check-audit: the exception for ${exception.id} in ${exception.package} was due for review on ${exception.until}`);
for (const exception of unused)
    console.error(`check-audit: the audit no longer reports ${exception.id} in ${exception.package}; remove its exception`);
if (blocking.length || expired.length || unused.length)
    process.exit(1);
console.log(`check-audit: OK (${exceptions.length} reviewed exception${exceptions.length === 1 ? '' : 's'}, nothing else at moderate or worse)`);
