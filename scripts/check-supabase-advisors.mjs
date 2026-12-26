#!/usr/bin/env node
/**
 * Gate 4. Runs Supabase's advisors against a local database with Kairo's migrations: splinter's
 * lints, the queries behind the Security and Performance Advisors in Supabase's dashboard. Fails on
 * any finding at WARN or ERROR that scripts/advisor-exceptions.json doesn't cover with a reason and a
 * review date, on an exception past that date, and on an exception nothing needs.
 *
 * Then it plants one finding of each kind Kairo has had, in a transaction it rolls back, and fails
 * if the lints miss any. A lint that misses its plant checks nothing.
 *
 * Usage: DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres node scripts/check-supabase-advisors.mjs
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { localDatabaseUrl, psqlOrThrow } from './lib/localDatabase.mjs';

const require = createRequire(import.meta.url);
const { advisorFindings, keyOf, lintScript, missedPlants } = require('./lib/advisorFindings.js');

// splinter.sql from github.com/supabase/splinter at this commit, byte for byte (scripts/vendor/splinter/README.md).
const SPLINTER_COMMIT = 'cc529aa9d3eeffd2e64576c7591e60b22abd205c';
const SPLINTER_SHA256 = 'e652eb2be316eaf44ad523e8b0e6e76bb4952942be86692811064d0b72402b46';

// One plant per finding Kairo's migrations have produced, each the finding splinter must report.
const PLANTS = [
  {
    what: 'a function that leaves its search_path to the caller',
    sql: "create function public.probe_plant_search_path() returns int language sql as 'select 1';",
    expect: ['function_search_path_mutable public.probe_plant_search_path'],
  },
  {
    what: 'a SECURITY DEFINER function anyone may call',
    sql: "create function public.probe_plant_definer() returns int language sql security definer set search_path = '' as 'select 1';",
    expect: ['anon_security_definer_function_executable public.probe_plant_definer', 'authenticated_security_definer_function_executable public.probe_plant_definer'],
  },
  {
    what: 'a table the API can read with row-level security off',
    sql: 'create table public.probe_plant_no_rls (id int primary key); grant select on public.probe_plant_no_rls to anon, authenticated;',
    expect: ['rls_disabled_in_public public.probe_plant_no_rls'],
  },
  {
    what: 'a table GraphQL shows to anyone',
    needs: 'pg_graphql',
    sql: 'create extension if not exists pg_graphql; create table public.probe_plant_graphql (id int primary key); alter table public.probe_plant_graphql enable row level security; grant select on public.probe_plant_graphql to anon, authenticated;',
    expect: ['pg_graphql_anon_table_exposed public.probe_plant_graphql', 'pg_graphql_authenticated_table_exposed public.probe_plant_graphql'],
  },
];

const splinter = readFileSync(new URL('./vendor/splinter/splinter.sql', import.meta.url), 'utf8');
const sha256 = createHash('sha256').update(splinter).digest('hex');
if (sha256 !== SPLINTER_SHA256) {
  console.error(`check-advisors: scripts/vendor/splinter/splinter.sql isn't splinter ${SPLINTER_COMMIT.slice(0, 7)} (sha256 ${sha256}).`);
  console.error('Copy splinter.sql from a splinter commit, then set SPLINTER_COMMIT and SPLINTER_SHA256 to match.');
  process.exit(2);
}

const url = localDatabaseUrl();
const lints = lintScript(splinter);
const run = (setup = '') => JSON.parse(psqlOrThrow(url, `begin${setup ? '' : ' transaction read only'};\n${setup}\n${lints}\nrollback;`));

const findings = run();
const exceptions = JSON.parse(readFileSync(new URL('./advisor-exceptions.json', import.meta.url), 'utf8'));
const today = new Date().toLocaleDateString('en-CA');
const { blocking, expired, unused } = advisorFindings(findings, exceptions, today);

for (const finding of blocking)
  console.error(`check-advisors: ${finding.level} ${keyOf(finding)}: ${finding.detail}\n  ${finding.remediation ?? ''}`);
for (const exception of expired)
  console.error(`check-advisors: the exception for ${exception.lint} was due for review on ${exception.until}`);
for (const { lint, object } of unused)
  console.error(`check-advisors: the advisors no longer report ${lint} on ${object}; remove it from its exception`);

// A plant that needs an extension runs where the extension is available. In CI, on a local
// Supabase, it always is, so a skip there means the check stopped covering something.
const available = new Set(psqlOrThrow(url, 'select name from pg_catalog.pg_available_extensions').split('\n'));
const planted = PLANTS.filter((plant) => !plant.needs || available.has(plant.needs));
const skipped = PLANTS.filter((plant) => !planted.includes(plant));
for (const plant of skipped)
  console[process.env.CI ? 'error' : 'log'](`check-advisors: skipped the plant for ${plant.what}, because ${plant.needs} isn't available on this database`);
const missed = missedPlants(run(planted.map((plant) => plant.sql).join('\n')), planted);
for (const expected of missed)
  console.error(`check-advisors: the lints missed a planted finding, ${expected}`);

if (blocking.length || expired.length || unused.length || missed.length || (skipped.length && process.env.CI))
  process.exit(1);
const caught = planted.reduce((sum, plant) => sum + plant.expect.length, 0);
const skips = skipped.length ? `, ${skipped.length} plant skipped` : '';
console.log(`check-advisors: OK (splinter ${SPLINTER_COMMIT.slice(0, 7)}, ${findings.length} findings, none at WARN or worse outside ${exceptions.length} reviewed exceptions; all ${caught} planted findings caught${skips})`);
