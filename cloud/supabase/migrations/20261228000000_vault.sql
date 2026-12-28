-- One account's history as a log the server cannot merge, and for Kairo cannot read.
--
-- Isolated development only: this belongs to the lab project in cloud/supabase, not to the live one.
-- The tables sit in a schema the API does not serve. A client reaches them only through the functions
-- below, each of which starts by proving who is calling and from which device, and none of which takes
-- an owner. Row-level security is on with no policy, so a table served by mistake shows nothing.
--
-- Every write locks its account's one row, so numbers are given in the order writes commit. A reader
-- that has everything up to a number can never have missed a smaller one.

create schema if not exists vault_private;
revoke all on schema vault_private from public;

create table vault_private.settings (
  only_row boolean primary key default true check (only_row),
  -- Kairo: true. A change that is not sealed is refused, whatever the client says.
  sealed_only boolean not null,
  max_bytes bigint not null
);
insert into vault_private.settings (sealed_only, max_bytes) values (true, 50 * 1024 * 1024);

create table vault_private.accounts (
  owner uuid primary key references auth.users (id) on delete cascade,
  generation bigint not null default 1,
  head bigint not null default 0,
  bytes bigint not null default 0
);

create table vault_private.devices (
  owner uuid not null references vault_private.accounts (owner) on delete cascade,
  device_id uuid not null,
  session_id uuid not null,
  public_key text not null check (length(public_key) between 40 and 100),
  sealed_key text check (length(sealed_key) <= 1000),
  added_at timestamptz not null default now(),
  revoked_at timestamptz,
  primary key (owner, device_id)
);
create index devices_by_session on vault_private.devices (session_id);

-- The first key set an account gets. The primary key is what keeps a second phone, setting up at the
-- same moment, from replacing it.
create table vault_private.keys (
  owner uuid primary key references vault_private.accounts (owner) on delete cascade,
  key_id text not null check (length(key_id) = 32),
  recovery text not null check (length(recovery) <= 1000)
);

create table vault_private.changes (
  owner uuid not null references vault_private.accounts (owner) on delete cascade,
  seq bigint not null,
  change_id text not null check (length(change_id) = 64),
  sealed boolean not null,
  body text not null check (octet_length(body) between 1 and 131072),
  primary key (owner, seq),
  unique (owner, change_id)
);

create table vault_private.resets (
  owner uuid not null references vault_private.accounts (owner) on delete cascade,
  reset_id text not null check (length(reset_id) = 64),
  generation bigint not null,
  primary key (owner, reset_id)
);

-- Kept after the account is gone, and nothing but its number: a restored backup is checked against it.
create table vault_private.deleted_accounts (
  owner uuid primary key,
  deleted_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['settings', 'accounts', 'devices', 'keys', 'changes', 'resets', 'deleted_accounts'] loop
    execute format('alter table vault_private.%I enable row level security', t);
    execute format('revoke all on vault_private.%I from public, anon, authenticated', t);
  end loop;
end $$;

-- The caller, if their session is still alive. A token outlives its session by up to an hour; this does not.
create function vault_private.person() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  who uuid := auth.uid();
  sess uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
begin
  if who is null or sess is null or not exists (select 1 from auth.sessions s where s.id = sess and s.user_id = who) then
    raise exception 'signed_out' using errcode = '28000';
  end if;
  if exists (select 1 from vault_private.devices d where d.session_id = sess and d.revoked_at is not null) then
    raise exception 'device_not_allowed' using errcode = '42501';
  end if;
  return who;
end $$;

-- The caller, from a device that is on the account and not revoked. Locks the account's row: `for update`
-- when `writes`, so writes take turns, and `for share` otherwise, so a read sees whole writes only.
create function vault_private.caller(writes boolean) returns vault_private.accounts
language plpgsql security definer set search_path = '' as $$
declare
  who uuid := vault_private.person();
  acc vault_private.accounts;
begin
  if writes then
    select * into acc from vault_private.accounts a where a.owner = who for update;
  else
    select * into acc from vault_private.accounts a where a.owner = who for share;
  end if;
  if not exists (select 1 from vault_private.devices d where d.owner = who
                 and d.session_id = (auth.jwt() ->> 'session_id')::uuid) then
    raise exception 'device_not_allowed' using errcode = '42501';
  end if;
  return acc;
end $$;

-- Parameters share names with columns because the names are the API; where both fit, the column is meant,
-- and a parameter is written with its function's name.

-- Puts this session's device on the account. A revoked device stays revoked, and its session cannot
-- come back under another device's number.
create function public.vault_join(device_id uuid, public_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  who uuid := vault_private.person();
  sess uuid := (auth.jwt() ->> 'session_id')::uuid;
  dev vault_private.devices;
  k vault_private.keys;
  acc vault_private.accounts;
begin
  insert into vault_private.accounts (owner) values (who) on conflict do nothing;
  select * into acc from vault_private.accounts a where a.owner = who for update;
  if exists (select 1 from vault_private.devices d where d.owner = who and d.revoked_at is not null
             and (d.session_id = sess or d.device_id = vault_join.device_id)) then
    raise exception 'device_not_allowed' using errcode = '42501';
  end if;
  insert into vault_private.devices as d (owner, device_id, session_id, public_key)
    values (who, vault_join.device_id, sess, vault_join.public_key)
    on conflict (owner, device_id) do update set session_id = excluded.session_id
    where d.public_key = excluded.public_key
    returning * into dev;
  if dev.device_id is null then
    raise exception 'device_not_allowed' using errcode = '42501';
  end if;
  select * into k from vault_private.keys q where q.owner = who;
  return jsonb_build_object('generation', acc.generation, 'head', acc.head, 'key_id', k.key_id,
    'recovery', k.recovery, 'sealed_key', dev.sealed_key);
end $$;

-- The first caller's key set stands. Everyone gets back the one that stands.
create function public.vault_set_keys(key_id text, recovery text) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare acc vault_private.accounts := vault_private.caller(true); k vault_private.keys;
begin
  insert into vault_private.keys (owner, key_id, recovery)
    values (acc.owner, vault_set_keys.key_id, vault_set_keys.recovery) on conflict do nothing;
  select * into k from vault_private.keys q where q.owner = acc.owner;
  return jsonb_build_object('key_id', k.key_id, 'recovery', k.recovery);
end $$;

create function public.vault_devices() returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare acc vault_private.accounts := vault_private.caller(false);
begin
  return (select coalesce(jsonb_agg(jsonb_build_object('device_id', d.device_id, 'public_key', d.public_key,
      'added_at', d.added_at, 'waiting', d.sealed_key is null, 'revoked', d.revoked_at is not null) order by d.added_at), '[]')
    from vault_private.devices d where d.owner = acc.owner);
end $$;

-- `public_key` is the one the approving person saw, so a key swapped in between is not approved.
create function public.vault_approve(device_id uuid, public_key text, sealed_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare acc vault_private.accounts := vault_private.caller(true); done int;
begin
  update vault_private.devices d set sealed_key = vault_approve.sealed_key
    where d.owner = acc.owner and d.device_id = vault_approve.device_id and d.public_key = vault_approve.public_key and d.revoked_at is null;
  get diagnostics done = row_count;
  return jsonb_build_object('approved', done = 1);
end $$;

create function public.vault_revoke(device_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare acc vault_private.accounts := vault_private.caller(true); done int;
begin
  update vault_private.devices d set revoked_at = now(), sealed_key = null
    where d.owner = acc.owner and d.device_id = vault_revoke.device_id and d.revoked_at is null;
  get diagnostics done = row_count;
  return jsonb_build_object('revoked', done = 1);
end $$;

-- Adds changes. The same change again adds nothing and is no error, so a lost answer can be asked for again.
create function public.vault_push(generation bigint, changes jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  acc vault_private.accounts := vault_private.caller(true);
  rules vault_private.settings;
  one jsonb;
  added bigint;
begin
  if generation <> acc.generation then
    return jsonb_build_object('generation', acc.generation, 'stale', true);
  end if;
  if jsonb_typeof(changes) <> 'array' or jsonb_array_length(changes) > 500 then
    raise exception 'too_many' using errcode = '22023';
  end if;
  select * into rules from vault_private.settings;
  for one in select value from jsonb_array_elements(changes) loop
    if rules.sealed_only and (one ->> 'sealed')::boolean is distinct from true then
      raise exception 'not_sealed' using errcode = '22023';
    end if;
    insert into vault_private.changes (owner, seq, change_id, sealed, body)
      values (acc.owner, acc.head + 1, one ->> 'id', (one ->> 'sealed')::boolean, one ->> 'body')
      on conflict (owner, change_id) do nothing;
    get diagnostics added = row_count;
    if added = 1 then
      acc.head := acc.head + 1;
      acc.bytes := acc.bytes + octet_length(one ->> 'body');
    end if;
  end loop;
  if acc.bytes > rules.max_bytes then
    raise exception 'full' using errcode = '53100';
  end if;
  update vault_private.accounts a set head = acc.head, bytes = acc.bytes where a.owner = acc.owner;
  return jsonb_build_object('generation', acc.generation, 'stale', false, 'head', acc.head);
end $$;

create function public.vault_pull(generation bigint, after bigint, most int) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare acc vault_private.accounts := vault_private.caller(false);
begin
  if generation <> acc.generation then
    return jsonb_build_object('generation', acc.generation, 'stale', true);
  end if;
  return jsonb_build_object('generation', acc.generation, 'stale', false, 'head', acc.head, 'changes',
    (select coalesce(jsonb_agg(jsonb_build_object('seq', c.seq, 'id', c.change_id, 'sealed', c.sealed, 'body', c.body) order by c.seq), '[]')
     from (select * from vault_private.changes x where x.owner = acc.owner and x.seq > vault_pull.after
           order by x.seq limit least(greatest(vault_pull.most, 1), 500)) c));
end $$;

-- Clears the history of one generation, once. The same reset again gives the same answer and clears
-- nothing; a reset of a generation already gone clears nothing either.
create function public.vault_reset(generation bigint, reset_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare acc vault_private.accounts := vault_private.caller(true); done bigint;
begin
  select r.generation into done from vault_private.resets r where r.owner = acc.owner and r.reset_id = vault_reset.reset_id;
  if done is null and generation = acc.generation then
    done := acc.generation + 1;
    delete from vault_private.changes c where c.owner = acc.owner;
    insert into vault_private.resets (owner, reset_id, generation) values (acc.owner, vault_reset.reset_id, done);
    update vault_private.accounts a set generation = done, head = 0, bytes = 0 where a.owner = acc.owner;
    acc.generation := done;
  end if;
  return jsonb_build_object('generation', acc.generation, 'made', done);
end $$;

-- Everything of the account, and the account. Asks for a sign-in within the last ten minutes: a
-- refreshed token is new, but the sign-in behind it is not.
create function public.vault_delete_account() returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare who uuid := vault_private.person(); signed_in bigint;
begin
  select max((m ->> 'timestamp')::bigint) into signed_in
    from jsonb_array_elements(case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr' else '[]' end) m
    where jsonb_typeof(m) = 'object';
  if signed_in is null or signed_in < extract(epoch from now()) - 600 then
    raise exception 'sign_in_again' using errcode = '28000';
  end if;
  insert into vault_private.deleted_accounts (owner) values (who) on conflict do nothing;
  delete from auth.users u where u.id = who;
  return jsonb_build_object('deleted', true);
end $$;

do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'vault_private' or (n.nspname = 'public' and p.proname like 'vault\_%') loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like 'vault\_%' loop
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
