#!/usr/bin/env node
/**
 * Ship bar gate 8: what the database spends on sync at a stated number of accounts, with row-level
 * security on, measured with pgbench.
 *
 * Against a local Postgres with Kairo's migrations (DATABASE_URL must name this machine), it seeds
 * accounts whose histories follow a long tail (most a few months, a few ten years), then sends the
 * requests a phone's sync makes, each in its own transaction as that account (the `authenticated` role
 * with its JWT claims), in the shape PostgREST sends them:
 * - pull: the watermark, the six many-row tables changed since the last pull, with an exact count,
 *   and the three one-row tables (src/cloud/sync/cloudTables.js);
 * - push: one mood save and one check-off;
 * - restore: every row of a ten-year account, 1,000 rows a page, as a new phone reads it.
 * It reports latency with one client, throughput as clients grow, and latency at the target rate.
 * Then it rewrites every policy to call auth.uid() once per statement, `(select auth.uid())` as
 * Supabase recommends, runs the pull again, and puts the policies back. The seeded accounts are
 * deleted at the end. What it measures is the database alone: no PostgREST, no network.
 *
 * Usage: DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres npm run load-test
 *   --users 10000      accounts to seed (the gate 8 target until Maxi sets one)
 *   --rate 15          syncs a second for the target run
 *   --seconds 20       length of each timed run
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { MULTI_ROW_TABLES, SINGLE_ROW_TABLES } from '../src/cloud/sync/cloudTables.js';
import { localDatabaseUrl, policySql, psqlOrThrow } from './lib/localDatabase.mjs';

const url = localDatabaseUrl();
const option = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : fallback;
};
const USERS = option('users', 10000);
const RATE = option('rate', 15);
const SECONDS = option('seconds', 20);
/** Seeded accounts share this id prefix, so the script only ever touches its own. */
const ID_PREFIX = '00000000-0000-4000-9000-';
const sql = (text) => psqlOrThrow(url, text);
const userId = (n) => `('${ID_PREFIX}' || lpad(to_hex(${n}), 12, '0'))::uuid`;

/**
 * Seeds `USERS` accounts. Every hundredth has ten years of history; the rest follow an exponential
 * tail with a 120-day mean. Per day of history: a mood, two check-offs, a goal log every third day and
 * a reminder every fifth. Per account: two goals, eight settings and the one-row tables.
 */
function seed() {
  sql(`select setseed(0.42);
    create table public.load_test_users as
      select i, ${userId('i')} as id,
        case when i % 100 = 0 then 3650 else least(3650, greatest(1, floor(-ln(1 - random()) * 120)))::int end as days
      from generate_series(1, ${USERS}) i;
    insert into auth.users (id, email) select id, 'load-' || i || '@example.com' from public.load_test_users;
    insert into public.mood_entries (user_id, date, mood, note, note_at_ms, created_at_ms, updated_at_ms)
      select u.id, date '2026-12-01' - d, (array['A','B','C','D','F'])[1 + d % 5], '', 0, 1, 1
      from public.load_test_users u, generate_series(0, u.days - 1) d;
    insert into public.habit_selections (user_id, date, habit_id, updated_at_ms)
      select u.id, date '2026-12-01' - d, h, 1
      from public.load_test_users u, generate_series(0, u.days - 1) d, unnest(array['workout', 'read_book']) h;
    insert into public.goals (user_id, id, payload_json, updated_at_ms)
      select u.id, g, jsonb_build_object('id', g, 'title', 'Goal'), 1 from public.load_test_users u, unnest(array['g1', 'g2']) g;
    insert into public.goal_progress (user_id, goal_id, date, value, created_at_ms, updated_at_ms)
      select u.id, 'g1', date '2026-12-01' - d, 1, 1, 1
      from public.load_test_users u, generate_series(0, u.days - 1, 3) d;
    insert into public.reminder_items (user_id, id, date, item_json, updated_at_ms)
      select u.id, 'r' || d, date '2026-12-01' - d, jsonb_build_object('id', 'r' || d, 'title', 'Water plants'), 1
      from public.load_test_users u, generate_series(0, u.days - 1, 5) d;
    insert into public.setting_items (user_id, key, value_json, updated_at_ms)
      select u.id, 'setting' || k, to_jsonb(k), 1 from public.load_test_users u, generate_series(1, 8) k;
    insert into public.tracked_habits (user_id, habit_ids, updated_at_ms) select id, '["workout","read_book"]', 1 from public.load_test_users;
    insert into public.tasks_records (user_id, payload_json, updated_at_ms) select id, '{}', 1 from public.load_test_users;
    insert into public.insights_reflection_timing (user_id, payload_json, updated_at_ms) select id, '{}', 1 from public.load_test_users;
    analyze;`);
}
function cleanUp() {
  sql(`delete from auth.users where id::text like '${ID_PREFIX}%';
    drop table if exists public.load_test_users;`);
}

/** One request: its own transaction, as account `:u`, as PostgREST runs it. */
const request = (statement) => `begin;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', ${userId(':u')}, 'role', 'authenticated')::text, true);
${statement};
commit;
`;
/**
 * One page of `table` for the account, with an exact count of what is left, in PostgREST's shape.
 * `filter` picks the rows: changed since the last pull, or after the last key a restore read.
 */
function pageRead(table, { columns, key }, filter = `changed_xid >= ':since'::xid8`) {
  const where = `user_id = ${userId(':u')} and ${filter}`;
  return request(`with pgrst_source as (select ${columns} from public.${table} where ${where} order by ${key.join(', ')} limit 1000)
select (select count(*) from public.${table} where ${where}) as total, count(t) as page_total, coalesce(json_agg(t), '[]') as body
from (select * from pgrst_source) t`);
}
const rowRead = (table, column) => request(`select coalesce(json_agg(t), '[]') from (select ${column} from public.${table} where user_id = ${userId(':u')} limit 2) t`);

const SCRIPTS = {
  pull: ['\\set u random(1, :users)\n', request('select public.sync_watermark()'),
    ...Object.entries(MULTI_ROW_TABLES).map(([table, spec]) => pageRead(table, spec)),
    ...Object.entries(SINGLE_ROW_TABLES).map(([table, column]) => rowRead(table, column))].join(''),
  // A ten-year account's dates run from 2026-12-01 back 3,650 days; each page starts after the last.
  restore: ['\\set k random(1, :users / 100)\n\\set u :k * 100\n', request('select public.sync_watermark()'),
    ...[0, 1, 2, 3].map((page) => pageRead('mood_entries', MULTI_ROW_TABLES.mood_entries, `date > date '2016-12-03' + ${page * 1000}`)),
    ...[0, 1, 2, 3, 4, 5, 6, 7].map((page) => pageRead('habit_selections', MULTI_ROW_TABLES.habit_selections, `date > date '2016-12-03' + ${page * 500}`)),
    ...[0, 1].map((page) => pageRead('goal_progress', MULTI_ROW_TABLES.goal_progress, `date > date '2016-12-03' + ${page * 3000}`)),
    ...['goals', 'reminder_items', 'setting_items'].map((table) => pageRead(table, MULTI_ROW_TABLES[table], 'true')),
    ...Object.entries(SINGLE_ROW_TABLES).map(([table, column]) => rowRead(table, column))].join(''),
  push: ['\\set u random(1, :users)\n\\set d random(0, 30)\n',
    // The row the app sends for a grade saved without a note (cloudPush.js moodRow): every column, so
    // the keep-newer trigger weighs the grade, the note and the day each by its own time.
    request(`insert into public.mood_entries (user_id, date, mood, mood_at_ms, note, note_at_ms, created_at_ms, updated_at_ms, deleted_at)
values (${userId(':u')}, date '2026-12-01' - :d, 'A', (extract(epoch from clock_timestamp()) * 1000)::bigint, '', (extract(epoch from clock_timestamp()) * 1000)::bigint, 1, (extract(epoch from clock_timestamp()) * 1000)::bigint, null)
on conflict (user_id, date) do update set mood = excluded.mood, mood_at_ms = excluded.mood_at_ms, note = excluded.note, note_at_ms = excluded.note_at_ms, created_at_ms = excluded.created_at_ms, updated_at_ms = excluded.updated_at_ms, deleted_at = excluded.deleted_at`),
    request(`insert into public.habit_selections (user_id, date, habit_id, updated_at_ms, deleted_at)
values (${userId(':u')}, date '2026-12-01' - :d, 'workout', (extract(epoch from clock_timestamp()) * 1000)::bigint, null)
on conflict (user_id, date, habit_id) do update set updated_at_ms = excluded.updated_at_ms, deleted_at = excluded.deleted_at`)].join(''),
};

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'kairo-load-'));
for (const [name, text] of Object.entries(SCRIPTS))
  fs.writeFileSync(path.join(work, `${name}.sql`), text);

/** Runs pgbench and returns transactions a second and latency percentiles (ms) from its per-transaction log. */
function bench({ scripts, clients, rate, since }) {
  const logDir = fs.mkdtempSync(path.join(work, 'log-'));
  const args = [url, '-n', '-c', String(clients), '-j', String(Math.min(clients, os.cpus().length)), '-T', String(SECONDS),
    '-D', `users=${USERS}`, '-D', `since=${since}`, '--log', `--log-prefix=${path.join(logDir, 'tx')}`,
    ...(rate ? ['--rate', String(rate)] : []),
    ...Object.entries(scripts).flatMap(([name, weight]) => ['-f', `${path.join(work, `${name}.sql`)}@${weight}`])];
  const run = spawnSync('pgbench', args, { encoding: 'utf8' });
  if (run.error)
    throw new Error(`pgbench didn't start (${run.error.code}). It comes with the PostgreSQL server package.`);
  if (run.status !== 0)
    throw new Error(`pgbench failed:\n${run.stderr}`);
  const latencies = fs.readdirSync(logDir).flatMap((file) => fs.readFileSync(path.join(logDir, file), 'utf8').trim().split('\n'))
    .filter(Boolean).map((line) => Number(line.split(' ')[2]) / 1000).sort((a, b) => a - b);
  const at = (p) => latencies[Math.min(latencies.length - 1, Math.floor(p * latencies.length))];
  return {
    tps: Number(run.stdout.match(/tps = ([\d.]+)/)[1]),
    count: latencies.length,
    p50: at(0.5),
    p95: at(0.95),
    p99: at(0.99),
    // With --rate, how late transactions started against their schedule: 0 when the database keeps up.
    lag: run.stdout.match(/schedule lag: avg ([\d.]+) \(max ([\d.]+)\) ms/)?.slice(1).map(Number),
  };
}
const ms = (value) => value.toFixed(1);

/** Rewrites every policy so auth.uid() runs once per statement, runs `fn`, then puts the policies back. */
function withInitPlanPolicies(fn) {
  const tables = sql(`select string_agg(distinct tablename, ',') from pg_policies where schemaname = 'public'`).split(',');
  const original = tables.map((table) => policySql(url, table));
  const rewritten = original.map(({ drop, create }) => `${drop}\n${create.replaceAll('auth.uid()', '(select auth.uid())')}`).join('\n');
  sql(`begin;\n${rewritten}\ncommit;`);
  try {
    return fn();
  }
  finally {
    sql(`begin;\n${original.map(({ drop, create }) => `${drop}\n${create}`).join('\n')}\ncommit;`);
  }
}

cleanUp();
const started = Date.now();
seed();
try {
  const counts = sql(`select json_object_agg(t, n) from (values
    ('mood_entries', (select count(*) from public.mood_entries where user_id::text like '${ID_PREFIX}%')),
    ('habit_selections', (select count(*) from public.habit_selections where user_id::text like '${ID_PREFIX}%')),
    ('goal_progress', (select count(*) from public.goal_progress where user_id::text like '${ID_PREFIX}%')),
    ('reminder_items', (select count(*) from public.reminder_items where user_id::text like '${ID_PREFIX}%'))) v(t, n)`);
  const tail = sql(`select json_build_object('median', percentile_disc(0.5) within group (order by days), 'p99', percentile_disc(0.99) within group (order by days), 'ten_years', count(*) filter (where days = 3650)) from public.load_test_users`);
  const since = sql('select pg_catalog.pg_snapshot_xmin(pg_catalog.pg_current_snapshot())::text');
  console.log(`Seeded ${USERS} accounts in ${Math.round((Date.now() - started) / 1000)} s: ${counts}; days of history ${tail}`);
  console.log(`Postgres ${sql('show server_version')}, ${os.cpus().length} CPUs, shared_buffers ${sql('show shared_buffers')}, ${SECONDS} s a run\n`);

  console.log('| Run | Syncs a second | Count | p50 ms | p95 ms | p99 ms |');
  console.log('|---|---|---|---|---|---|');
  const row = (label, r) => console.log(`| ${label} | ${r.tps.toFixed(0)} | ${r.count} | ${ms(r.p50)} | ${ms(r.p95)} | ${ms(r.p99)} |`);
  row('pull, 1 client', bench({ scripts: { pull: 1 }, clients: 1, since }));
  row('push, 1 client', bench({ scripts: { push: 1 }, clients: 1, since }));
  row('restore of a ten-year account, 1 client', bench({ scripts: { restore: 1 }, clients: 1, since }));
  for (const clients of [4, 16])
    row(`pull, ${clients} clients`, bench({ scripts: { pull: 1 }, clients, since }));
  const target = bench({ scripts: { pull: 4, push: 1 }, clients: 8, rate: RATE, since });
  row(`target: ${RATE} syncs a second, 4 pulls to 1 push; start lag avg ${target.lag?.[0] ?? '?'} ms, max ${target.lag?.[1] ?? '?'} ms`, target);
  // Policies as written against (select auth.uid()), alternated so drift in the machine hits both.
  const compare = { 'auth.uid()': [], '(select auth.uid())': [] };
  for (let i = 0; i < 3; i += 1) {
    compare['auth.uid()'].push(bench({ scripts: { pull: 1 }, clients: 4, since }));
    compare['(select auth.uid())'].push(withInitPlanPolicies(() => bench({ scripts: { pull: 1 }, clients: 4, since })));
  }
  const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  for (const [form, runs] of Object.entries(compare))
    console.log(`| pull, 4 clients, policies with ${form}: median of ${runs.length} | ${median(runs.map((r) => r.tps)).toFixed(0)} (${runs.map((r) => r.tps.toFixed(0)).join(', ')}) | ${runs.reduce((n, r) => n + r.count, 0)} | ${ms(median(runs.map((r) => r.p50)))} | ${ms(median(runs.map((r) => r.p95)))} | ${ms(median(runs.map((r) => r.p99)))} |`);
}
finally {
  cleanUp();
  fs.rmSync(work, { recursive: true, force: true });
}
