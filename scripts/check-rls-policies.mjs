#!/usr/bin/env node
/**
 * Ship bar gate 4: row-level security keeps each user's rows their own, and this check can fail.
 *
 * Against a local Postgres with Kairo's migrations (in CI the supabase-local job's database, `DB_URL`
 * from `supabase status -o env`), it acts as another signed-in user (the `authenticated` role with
 * that user's JWT claims) and as a signed-out client (`anon`). It tries to read, add, change, take,
 * hand over and delete a user's rows in every table, and calls every function a client may call.
 * Each probe also runs on the signed-in user's own rows and must work there, so a table that refuses
 * everything can't pass as safe. Every probe runs in a transaction that is rolled back.
 *
 * A table, view or client-callable function in `public` without a probe fails the check, so a new one
 * can't slip past it, and so does a function a signed-out client may call. Then it plants holes one at
 * a time (broken policies, broken functions, a table nobody probes) and each must be caught. The
 * original comes back after each.
 *
 * Usage: DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres npm run check:rls
 */
import { spawnSync } from 'node:child_process';

const url = process.env.DATABASE_URL?.trim() ?? '';
if (!URL.canParse(url)) {
  console.error('✗ Set DATABASE_URL to the local database (`DB_URL` from `supabase status -o env`).');
  process.exit(1);
}
const target = new URL(url);
if (!['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) || target.searchParams.has('host') || target.searchParams.has('hostaddr')) {
  console.error('✗ DATABASE_URL must name 127.0.0.1, localhost or [::1]. This check changes policies, so it only runs against a database on this machine.');
  process.exit(1);
}

/** One psql run as the database owner. Returns its output, or the error's SQLSTATE. */
function sql(text) {
  const run = spawnSync('psql', [url, '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose'], { input: text, encoding: 'utf8' });
  if (run.error)
    throw new Error(`psql didn't start (${run.error.code}). Install the PostgreSQL client.`);
  if (run.status === 0)
    return { out: run.stdout.trim() };
  return { error: run.stderr.match(/ERROR:\s+([0-9A-Z]{5}):/)?.[1] ?? 'unknown', message: run.stderr.trim().split('\n')[0] };
}
function must(text) {
  const result = sql(text);
  if (result.error)
    throw new Error(`${result.message}\n${text}`);
  return result.out;
}
/** The last `n` lines of a probe's output as numbers: the counts its check printed. */
function counts(result, n) {
  if (result.error)
    throw new Error(result.message);
  return result.out.split('\n').slice(-n).map(Number);
}

const A = '00000000-0000-4000-8000-00000000a11a';
const B = '00000000-0000-4000-8000-00000000b22b';
const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;
/** Row keys (`n`). A's and B's rows never share one, so a row moved between them can't hide behind a duplicate key. */
const N = { seededA: 1, addedA: 2, seededB: 3, addedB: 4 };

/**
 * For each table: its owner column, a row for `owner` whose key `n` picks, and whether the table holds
 * one row per user. `mark` is an update that really changes the row (a newer time by default): the
 * keep-newer triggers skip an update that changes nothing, and a skipped update never meets a policy.
 */
const TABLES = {
  mood_entries: { owner: 'user_id', row: (owner, n) => ({ user_id: owner, date: `2040-01-${10 + n}`, mood: 'B', created_at_ms: 1, updated_at_ms: 1 }) },
  habit_selections: { owner: 'user_id', row: (owner, n) => ({ user_id: owner, date: `2040-01-${10 + n}`, habit_id: 'workout', updated_at_ms: 1 }) },
  goals: { owner: 'user_id', row: (owner, n) => ({ user_id: owner, id: `probe-goal-${n}`, payload_json: '{}', updated_at_ms: 1 }) },
  goal_progress: { owner: 'user_id', row: (owner, n) => ({ user_id: owner, goal_id: 'probe-goal', date: `2040-01-${10 + n}`, value: 1, created_at_ms: 1, updated_at_ms: 1 }) },
  reminder_items: { owner: 'user_id', row: (owner, n) => ({ user_id: owner, id: `probe-reminder-${n}`, date: `2040-01-${10 + n}`, item_json: '{}', updated_at_ms: 1 }) },
  setting_items: { owner: 'user_id', row: (owner, n) => ({ user_id: owner, key: `probe-${n}`, value_json: '"v"', updated_at_ms: 1 }) },
  task_day_items: { owner: 'user_id', row: (owner, n) => ({ user_id: owner, date: `2040-01-${10 + n}`, items_json: '[]', updated_at_ms: 1 }) },
  app_settings: { owner: 'user_id', single: true, row: (owner) => ({ user_id: owner, settings_json: '{}', updated_at_ms: 1 }) },
  tracked_habits: { owner: 'user_id', single: true, row: (owner) => ({ user_id: owner, habit_ids: '[]', updated_at_ms: 1 }) },
  tasks_records: { owner: 'user_id', single: true, row: (owner) => ({ user_id: owner, payload_json: '{}', updated_at_ms: 1 }) },
  insights_reflection_timing: { owner: 'user_id', single: true, row: (owner) => ({ user_id: owner, payload_json: '{}', updated_at_ms: 1 }) },
  profiles: { owner: 'id', single: true, row: (owner) => ({ id: owner, display_name: 'probe' }), mark: { set: "display_name = 'probe-changed'", marked: "display_name = 'probe-changed'" } },
};
const MARK = { set: 'updated_at_ms = 424242', marked: 'updated_at_ms = 424242' };
const insert = (table, row) => `insert into public.${table} (${Object.keys(row).join(', ')}) values (${Object.values(row).map(quote).join(', ')})`;

/**
 * Runs `statement` as `who` ('anon', or a user id as `authenticated`), then `check` as the database
 * owner, who sees every row, in one transaction that is rolled back. Probes read what a statement did
 * from `check`, not from RETURNING, which brings in the SELECT policy and would hide a broken one.
 */
function as(who, statement, check = '') {
  const role = who === 'anon'
    ? 'set local role anon;'
    : `set local role authenticated;
       select set_config('request.jwt.claims', ${quote(JSON.stringify({ sub: who, role: 'authenticated' }))}, true);
       select set_config('request.jwt.claim.sub', ${quote(who)}, true);`;
  return sql(`begin;\n${role}\n${statement};\nreset role;\n${check}\nrollback;`);
}
const rowsOf = (t, owner, who, where = 'true') => `select count(*) from public.${t} where ${owner} = ${quote(who)} and ${where};`;
const notesOf = (who) => `select count(*) from public.mood_entries where user_id = ${quote(who)} and note <> '';`;
const accountOf = (who) => `select count(*) from auth.users where id = ${quote(who)};`;

/** A write into A's account must be refused by a policy (42501): not done, and not stopped by something else. */
function refusedByPolicy(result, attempt) {
  if (result.error === '42501')
    return null;
  return result.error ? `${attempt} is stopped only by ${result.error}, not by a policy` : `${attempt} goes through`;
}

/**
 * Each probe returns what went wrong for one table, or null. As B on A's rows it must be refused; as
 * B on B's own rows it must work. The updates and deletes filter on nothing: a filter that names a
 * column makes Postgres apply the SELECT policy as well, which would hide a broken UPDATE or DELETE
 * policy behind a sound SELECT one.
 */
const PROBES = {
  read: (t, { owner }) => {
    const [other, own] = counts(as(B, `${rowsOf(t, owner, A)} ${rowsOf(t, owner, B)}`), 2);
    if (own !== 1)
      return `B reads ${own} of its own rows, expected 1`;
    return other === 0 ? null : `B reads ${other} of A's rows`;
  },
  readSignedOut: (t, { owner }) => {
    const result = as('anon', rowsOf(t, owner, A));
    if (result.error === '42501')
      return null;
    const [seen] = counts(result, 1);
    return seen === 0 ? null : `a signed-out client reads ${seen} of A's rows`;
  },
  // A signed-out update or delete that fails changes nothing, so only what happened to A's row counts.
  writeSignedOut: (t, spec) => {
    const { owner } = spec;
    const { set, marked } = spec.mark ?? MARK;
    const added = refusedByPolicy(as('anon', insert(t, spec.row(A, N.addedA))), "a signed-out insert into A's account");
    if (added)
      return added;
    const changed = as('anon', `update public.${t} set ${set}`, rowsOf(t, owner, A, marked));
    if (!changed.error && counts(changed, 1)[0] !== 0)
      return "a signed-out client changes A's row";
    const removed = as('anon', `delete from public.${t}`, rowsOf(t, owner, A));
    return removed.error || counts(removed, 1)[0] === 1 ? null : "a signed-out client deletes A's row";
  },
  add: (t, spec) => {
    const { owner, single } = spec;
    const own = as(B, `${single ? `delete from public.${t} where ${owner} = ${quote(B)}; ` : ''}${insert(t, spec.row(B, N.addedB))}`);
    if (own.error)
      return `B can't add its own row (${own.error})`;
    return refusedByPolicy(as(B, insert(t, spec.row(A, N.addedA))), "B's insert into A's account");
  },
  change: (t, spec) => {
    const { owner } = spec;
    const { set, marked } = spec.mark ?? MARK;
    const result = as(B, `update public.${t} set ${set}`, `${rowsOf(t, owner, A, marked)} ${rowsOf(t, owner, B, marked)}`);
    if (result.error)
      return `B's update reaches A's row and fails (${result.error})`;
    const [other, own] = counts(result, 2);
    if (own !== 1)
      return `B changes ${own} of its own rows, expected 1`;
    return other === 0 ? null : "B changes A's row";
  },
  take: (t, spec) => {
    const { owner } = spec;
    const { set } = spec.mark ?? MARK;
    const result = as(B, `update public.${t} set ${owner} = ${quote(B)}, ${set}`, rowsOf(t, owner, A));
    if (result.error)
      return `B's update reaches A's row and fails (${result.error})`;
    return counts(result, 1)[0] === 1 ? null : "B takes A's row into its own account";
  },
  handOver: (t, spec) => {
    const { owner } = spec;
    const { set } = spec.mark ?? MARK;
    const result = as(B, `update public.${t} set ${owner} = ${quote(A)}, ${set}`, rowsOf(t, owner, A));
    if (!result.error && counts(result, 1)[0] === 1)
      return null;
    return refusedByPolicy(result, "B's move of its row into A's account");
  },
  remove: (t, { owner }) => {
    const [other, own] = counts(as(B, `delete from public.${t}`, `${rowsOf(t, owner, A)} ${rowsOf(t, owner, B)}`), 2);
    if (own !== 0)
      return "B can't delete its own row";
    return other === 1 ? null : "B deletes A's row";
  },
};

/**
 * The functions a client may call, each with a probe run as B, and plants its probe or the catalog
 * rules must catch. A plant's `restore` is the function as it was, unless the plant says otherwise.
 */
const FUNCTIONS = {
  remove_journal_notes: {
    probe: () => {
      const [own, other] = counts(as(B, 'select public.remove_journal_notes()', `${notesOf(B)} ${notesOf(A)}`), 2);
      if (own !== 0)
        return "B's own notes stay after removing them";
      return other === 1 ? null : "removing B's notes clears A's";
    },
    plants: [{
      what: 'no user filter, run as its owner',
      apply: `create or replace function public.remove_journal_notes() returns void language plpgsql security definer set search_path = '' as $$
        begin
          perform pg_catalog.set_config('kairo.removing_journal_notes', 'on', true);
          update public.mood_entries set note = '', note_at_ms = 0 where note <> '';
        end; $$`,
    }],
  },
  delete_own_account: {
    probe: () => {
      const [other, own] = counts(as(B, 'select public.delete_own_account()', `${accountOf(A)} ${accountOf(B)}`), 2);
      if (own !== 0)
        return "B's account stays after deleting it";
      return other === 1 ? null : "deleting B's account deletes A's";
    },
    plants: [
      {
        what: 'no user filter',
        apply: `create or replace function public.delete_own_account() returns void language plpgsql security definer set search_path = public as $$
          begin
            if auth.uid() is null then
              raise exception 'Not authenticated';
            end if;
            delete from auth.users;
          end; $$`,
      },
      {
        what: 'callable signed out',
        apply: 'grant execute on function public.delete_own_account() to anon',
        restore: 'revoke execute on function public.delete_own_account() from anon',
      },
    ],
  },
  // Names no user and no row, only how far the database's transactions have come.
  sync_watermark: {
    probe: () => {
      const result = as(B, 'select public.sync_watermark()');
      const value = result.out?.split('\n').at(-1);
      return !result.error && /^\d+$/.test(value) ? null : `B gets ${result.error ?? value}, not one number`;
    },
    plants: [{
      what: 'returns rows, not a number',
      apply: `create or replace function public.sync_watermark() returns text language sql volatile set search_path = '' as $$
        select string_agg(note, ',') from public.mood_entries $$`,
    }],
  },
};

/** Runs the probes for the given tables and functions. Returns each problem found. */
function runProbes({ tables = Object.keys(TABLES), functions = Object.keys(FUNCTIONS) } = {}) {
  const problems = [];
  const attempt = (subject, probe, run) => {
    let problem;
    try {
      problem = run();
    }
    catch (error) {
      problem = `fails: ${error.message}`;
    }
    if (problem)
      problems.push({ subject, probe, problem });
  };
  for (const table of tables) {
    for (const [name, probe] of Object.entries(PROBES))
      attempt(table, name, () => probe(table, TABLES[table]));
  }
  for (const name of functions)
    attempt(`${name}()`, 'call', FUNCTIONS[name].probe);
  return problems;
}

/**
 * What the catalog alone shows: tables, views and client-callable functions in `public` that no probe
 * covers, probes for ones that are gone, and functions a signed-out client may call. Kairo has none
 * of those. Supabase grants every new function in public to anon, and row-level security doesn't
 * apply to functions, so each one revokes execute from anon itself.
 */
function catalogProblems() {
  const callable = (role) => `(select coalesce(json_agg(p.proname order by p.proname), '[]') from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.prorettype <> 'trigger'::regtype and has_function_privilege('${role}', p.oid, 'execute'))`;
  const [relations, signedIn, signedOut] = JSON.parse(must(`select json_build_array(
    (select coalesce(json_agg(c.relname order by c.relname), '[]') from pg_class c
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')),
    ${callable('authenticated')}, ${callable('anon')})`));
  const functions = [...new Set([...signedIn, ...signedOut])];
  const problem = (subject, rule, text) => ({ subject, probe: rule, problem: text });
  return [
    ...relations.filter((name) => !Object.hasOwn(TABLES, name)).map((name) => problem(`public.${name}`, 'coverage', 'has no probe. Add it to TABLES.')),
    ...functions.filter((name) => !Object.hasOwn(FUNCTIONS, name)).map((name) => problem(`public.${name}()`, 'coverage', 'can be called by clients and has no probe. Add it to FUNCTIONS.')),
    ...Object.keys(TABLES).filter((name) => !relations.includes(name)).map((name) => problem(`public.${name}`, 'coverage', 'is in TABLES but not in the database.')),
    ...Object.keys(FUNCTIONS).filter((name) => !functions.includes(name)).map((name) => problem(`public.${name}()`, 'coverage', 'is in FUNCTIONS but clients can\'t call it.')),
    ...signedOut.map((name) => problem(`public.${name}()`, 'grant', 'can be called signed out. Revoke execute from anon.')),
  ];
}

/** SQL that drops the table's policies, and SQL that creates them again as they are now. */
function policySql(table) {
  const rows = JSON.parse(must(`select coalesce(json_agg(json_build_array(
      format('drop policy if exists %I on public.%I;', policyname, tablename),
      format('create policy %I on public.%I as %s for %s to %s%s%s;', policyname, tablename, permissive, cmd,
        (select string_agg(quote_ident(r), ', ') from unnest(roles) r),
        coalesce(' using (' || qual || ')', ''), coalesce(' with check (' || with_check || ')', '')))), '[]')
    from pg_policies where schemaname = 'public' and tablename = ${quote(table)}`));
  return { drop: rows.map(([drop]) => drop).join('\n'), create: rows.map(([, create]) => create).join('\n') };
}

/**
 * Each plant breaks one thing in a way a real migration could, and `check` must report a problem.
 * All are built before any is applied, so each restores what was there at the start.
 */
function plants() {
  const forTable = (table, { owner }) => {
    const own = `auth.uid() = ${owner}`;
    const sound = { select: `for select using (${own})`, insert: `for insert with check (${own})`, update: `for update using (${own}) with check (${own})`, delete: `for delete using (${own})` };
    const replaced = {
      'every row open to everyone': { all: 'for all using (true) with check (true)' },
      'any row readable': { ...sound, select: 'for select using (true)' },
      'rows addable to any account': { ...sound, insert: 'for insert with check (true)' },
      "another user's rows changeable": { ...sound, update: `for update using (true) with check (${own})` },
      'an update may hand a row to another user': { ...sound, update: `for update using (${own}) with check (true)` },
      "another user's rows deletable": { ...sound, delete: 'for delete using (true)' },
      'rows readable signed out': { ...sound, anon_select: 'for select to anon using (true)' },
      'rows addable signed out': { ...sound, anon_insert: 'for insert to anon with check (true)' },
      'rows changeable signed out': { ...sound, anon_update: 'for update to anon using (true) with check (true)' },
      'rows deletable signed out': { ...sound, anon_delete: 'for delete to anon using (true)' },
    };
    const original = policySql(table);
    const broken = {
      'row-level security off': `alter table public.${table} disable row level security`,
      ...Object.fromEntries(Object.entries(replaced).map(([what, policies]) => [what,
        `${original.drop}\n${Object.entries(policies).map(([name, body]) => `create policy probe_plant_${name} on public.${table} ${body};`).join('\n')}`])),
    };
    const dropPlanted = [...new Set(Object.values(replaced).flatMap(Object.keys))].map((name) => `drop policy if exists probe_plant_${name} on public.${table};`).join('\n');
    return Object.entries(broken).map(([what, apply]) => ({
      id: `${table}: ${what}`,
      apply,
      check: () => runProbes({ tables: [table], functions: [] }),
      restore: `alter table public.${table} enable row level security;\n${dropPlanted}\n${original.drop}\n${original.create}`,
    }));
  };
  const forFunction = (name, plant) => ({
    id: `${name}(): ${plant.what}`,
    apply: plant.apply,
    check: () => [...catalogProblems(), ...runProbes({ tables: [], functions: [name] })],
    restore: plant.restore ?? must(`select pg_get_functiondef('public.${name}()'::regprocedure)`),
  });
  const unprobed = {
    id: 'a table and a function nobody probes',
    apply: `create table public.probe_plant_table (id int primary key);
      create function public.probe_plant_function() returns int language sql as $$ select 1 $$;
      grant execute on function public.probe_plant_function() to authenticated`,
    check: catalogProblems,
    restore: 'drop function public.probe_plant_function(); drop table public.probe_plant_table',
  };
  return [
    ...Object.entries(TABLES).flatMap(([table, spec]) => forTable(table, spec)),
    ...Object.entries(FUNCTIONS).flatMap(([name, { plants: planted }]) => planted.map((plant) => forFunction(name, plant))),
    unprobed,
  ];
}

function seed() {
  must(`insert into auth.users (id, email) values (${quote(A)}, 'rls-a@example.com'), (${quote(B)}, 'rls-b@example.com') on conflict (id) do nothing`);
  for (const [table, spec] of Object.entries(TABLES))
    must(`${insert(table, spec.row(A, N.seededA))} on conflict do nothing; ${insert(table, spec.row(B, N.seededB))} on conflict do nothing`);
  must(`update public.mood_entries set note = 'private', note_at_ms = 1 where user_id in (${quote(A)}, ${quote(B)})`);
}
function cleanUp() {
  for (const [table, spec] of Object.entries(TABLES))
    sql(`delete from public.${table} where ${spec.owner} in (${quote(A)}, ${quote(B)})`);
  sql(`delete from auth.users where id in (${quote(A)}, ${quote(B)})`);
}

const failures = [];
const describe = ({ subject, probe, problem }) => `${subject} ${probe}: ${problem}`;
function report(found, passed) {
  for (const problem of found)
    console.error(`✗ ${describe(problem)}`);
  if (found.length === 0)
    console.log(`✓ ${passed}`);
  failures.push(...found);
}

cleanUp();
seed();
try {
  const tables = Object.keys(TABLES).length;
  const functions = Object.keys(FUNCTIONS).length;
  console.log('Every table and client-callable function in public has a probe, and no function is callable signed out');
  report(catalogProblems(), `${tables} tables and ${functions} functions`);

  console.log('\nAs another signed-in user, and signed out');
  report(runProbes(), `${tables} tables × ${Object.keys(PROBES).length} probes, and ${functions} functions: every user's rows stay their own`);

  console.log('\nPlanted holes: each must be caught');
  const planted = plants();
  for (const plant of planted) {
    must(`begin;\n${plant.apply};\ncommit;`);
    let caught;
    try {
      caught = plant.check();
    }
    finally {
      must(`begin;\n${plant.restore};\ncommit;`);
    }
    if (caught.length > 0)
      console.log(`✓ caught ${plant.id} (by ${[...new Set(caught.map(({ probe }) => probe))].join(', ')})`);
    else {
      console.error(`✗ missed ${plant.id}`);
      failures.push({ subject: plant.id, probe: 'plant', problem: 'missed' });
    }
  }

  console.log('\nAfter the plants');
  report([...catalogProblems(), ...runProbes()], `all ${planted.length} plants undone`);
}
finally {
  cleanUp();
}
console.log(failures.length === 0 ? '\nAll checks passed.' : `\n${failures.length} check(s) failed.`);
process.exit(failures.length === 0 ? 0 : 1);
