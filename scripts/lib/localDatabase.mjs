/**
 * A Postgres on this machine, reached through psql, for scripts that change the database: planted
 * policies, seeded load. They must never run against a shared or live one.
 */
import { spawnSync } from 'node:child_process';

/** DATABASE_URL, when it names this machine. Otherwise the script stops with a message. */
export function localDatabaseUrl() {
  const url = process.env.DATABASE_URL?.trim() ?? '';
  if (!URL.canParse(url)) {
    console.error('✗ Set DATABASE_URL to the local database (`DB_URL` from `supabase status -o env`).');
    process.exit(1);
  }
  const target = new URL(url);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) || target.searchParams.has('host') || target.searchParams.has('hostaddr')) {
    console.error('✗ DATABASE_URL must name 127.0.0.1, localhost or [::1]. This script changes the database, so it only runs against one on this machine.');
    process.exit(1);
  }
  return url;
}

/** One psql run. Returns its output, or the error's SQLSTATE and first line. */
export function psql(url, text) {
  const run = spawnSync('psql', [url, '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose'], { input: text, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (run.error)
    throw new Error(`psql didn't start (${run.error.code}). Install the PostgreSQL client.`);
  if (run.status === 0)
    return { out: run.stdout.trim() };
  return { error: run.stderr.match(/ERROR:\s+([0-9A-Z]{5}):/)?.[1] ?? 'unknown', message: run.stderr.trim().split('\n')[0] };
}

/** One psql run that must succeed. Returns its output. */
export function psqlOrThrow(url, text) {
  const result = psql(url, text);
  if (result.error)
    throw new Error(`${result.message}\n${text.slice(0, 2000)}`);
  return result.out;
}

export const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;

/** SQL that drops a public table's policies, and SQL that creates them again as they are now. */
export function policySql(url, table) {
  const rows = JSON.parse(psqlOrThrow(url, `select coalesce(json_agg(json_build_array(
      format('drop policy if exists %I on public.%I;', policyname, tablename),
      format('create policy %I on public.%I as %s for %s to %s%s%s;', policyname, tablename, permissive, cmd,
        (select string_agg(quote_ident(r), ', ') from unnest(roles) r),
        coalesce(' using (' || qual || ')', ''), coalesce(' with check (' || with_check || ')', '')))), '[]')
    from pg_policies where schemaname = 'public' and tablename = ${quote(table)}`));
  return { drop: rows.map(([drop]) => drop).join('\n'), create: rows.map(([, create]) => create).join('\n') };
}
