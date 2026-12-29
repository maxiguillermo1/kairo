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
  link text not null default '',
  bytes bigint not null default 0,
  -- What the person agreed to have here, sealed like everything else. It belongs to one generation.
  terms text check (length(terms) <= 4000),
  -- A device was revoked and the key it knew is still in use.
  rotate boolean not null default false,
  -- Asked for by someone who could not show they are trusted, and not stopped since.
  delete_after timestamptz
);

create table vault_private.devices (
  owner uuid not null references vault_private.accounts (owner) on delete cascade,
  device_id uuid not null,
  session_id uuid not null,
  public_key text not null check (length(public_key) between 40 and 100),
  sealed_key text check (length(sealed_key) <= 1000),
  -- It showed that it holds the account's key. Until then it may only join and unlock.
  proven boolean not null default false,
  -- Made with the account's key from this device's number and public key, so the server cannot add a
  -- device of its own to the ones a new key is given to.
  member text check (length(member) = 64),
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
  recovery text not null check (length(recovery) <= 1000),
  -- What a device needs to seal a later key to the same recovery key. Sealed with the account's key.
  card text not null check (length(card) <= 1000),
  proof_hash text not null check (length(proof_hash) = 64)
);

create table vault_private.changes (
  owner uuid not null references vault_private.accounts (owner) on delete cascade,
  seq bigint not null,
  change_id text not null check (length(change_id) = 64),
  -- This change's name chained to the one before it. A device compares it with its own, so a history
  -- that was put back or cut and then written to does not pass for the one it read.
  link text not null,
  sealed boolean not null,
  body text not null check (octet_length(body) between 1 and 131072),
  primary key (owner, seq),
  unique (owner, change_id)
);

-- Each move from one generation to the next: a clear, after which nothing from before counts, or a
-- rewrite, which holds the same history again and lets the old log go.
create table vault_private.steps (
  owner uuid not null references vault_private.accounts (owner) on delete cascade,
  generation bigint not null,
  step_id text not null check (length(step_id) = 64),
  kind text not null check (kind in ('clear', 'rewrite')),
  key_id text check (length(key_id) = 32),
  -- Made with the key of the generation before. A device empties itself for a clear only when it holds.
  proof text not null check (length(proof) = 64),
  primary key (owner, generation),
  unique (owner, step_id)
);

-- A new key, sealed to each device that keeps its place.
create table vault_private.step_keys (
  owner uuid not null references vault_private.accounts (owner) on delete cascade,
  generation bigint not null,
  device_id uuid not null,
  sealed text not null check (length(sealed) <= 1000),
  primary key (owner, generation, device_id)
);

-- A rewrite on its way up. Nobody reads it until it takes the log's place whole.
create table vault_private.drafts (
  owner uuid not null references vault_private.accounts (owner) on delete cascade,
  draft_id uuid not null,
  seq bigint not null,
  change_id text not null check (length(change_id) = 64),
  sealed boolean not null,
  body text not null check (octet_length(body) between 1 and 131072),
  primary key (owner, draft_id, seq)
);

-- What a restored backup must not bring back: accounts deleted, devices revoked and histories cleared
-- since. It holds numbers, signatures and sealed keys, never content, and it has to be kept apart from
-- the backups it corrects. Nothing refers to an account here, so it outlives one.
create table vault_private.ledger (
  n bigint generated always as identity primary key,
  at timestamptz not null default now(),
  owner uuid not null,
  what text not null check (what in ('delete', 'revoke', 'step')),
  detail jsonb not null default '{}'
);
create index ledger_by_owner on vault_private.ledger (owner);

do $$
declare t text;
begin
  foreach t in array array['settings', 'accounts', 'devices', 'keys', 'changes', 'steps', 'step_keys', 'drafts', 'ledger'] loop
    execute format('alter table vault_private.%I enable row level security', t);
    execute format('revoke all on vault_private.%I from public, anon, authenticated', t);
  end loop;
end $$;

-- The caller, if their session is still alive. A token outlives its session by up to an hour; this does not.
create function vault_private.person() returns uuid
language plpgsql volatile security definer set search_path = '' as $$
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

-- The caller, from a device that is on the account and not revoked. `needs` is what the device must be:
-- 'joined', on the account; 'reading', as before, and where everything is sealed shown to hold the key;
-- 'trusted', shown to hold the key wherever there is one. So a password alone reads nothing sealed, and
-- clears, revokes and approves nothing. The account's row is locked first and everything is asked
-- after, so a call that waited behind a revoke is refused. `writes` take turns; reads share, and see
-- whole writes only.
create function vault_private.caller(writes boolean, needs text) returns vault_private.accounts
language plpgsql volatile security definer set search_path = '' as $$
declare
  who uuid;
  acc vault_private.accounts;
  dev vault_private.devices;
  sealed_only boolean := (select s.sealed_only from vault_private.settings s);
begin
  if writes then
    select * into acc from vault_private.accounts a where a.owner = auth.uid() for update;
  else
    select * into acc from vault_private.accounts a where a.owner = auth.uid() for share;
  end if;
  who := vault_private.person();
  select * into dev from vault_private.devices d where d.owner = who and d.revoked_at is null
    and d.session_id = (auth.jwt() ->> 'session_id')::uuid;
  if dev.device_id is null
     or (needs = 'reading' and sealed_only and not dev.proven)
     or (needs = 'trusted' and not dev.proven
         and (sealed_only or exists (select 1 from vault_private.keys k where k.owner = who))) then
    raise exception 'device_not_allowed' using errcode = '42501';
  end if;
  return acc;
end $$;

-- The number of the device the caller's session is on.
create function vault_private.this_device(who uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select d.device_id from vault_private.devices d where d.owner = who and d.revoked_at is null
    and d.session_id = (auth.jwt() ->> 'session_id')::uuid
$$;

-- Every key that was sealed to a device, oldest first.
create function vault_private.wraps(who uuid, device uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('key_id', t.key_id, 'wrap', w.sealed) order by w.generation), '[]')
    from vault_private.step_keys w join vault_private.steps t on t.owner = w.owner and t.generation = w.generation
    where w.owner = who and w.device_id = device
$$;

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
    on conflict (owner, device_id) do update set session_id = excluded.session_id, proven = false
    where d.public_key = excluded.public_key
    returning * into dev;
  if dev.device_id is null then
    raise exception 'device_not_allowed' using errcode = '42501';
  end if;
  select * into k from vault_private.keys q where q.owner = who;
  return jsonb_build_object('generation', acc.generation, 'head', acc.head, 'key_id', k.key_id,
    'recovery', k.recovery, 'sealed_key', dev.sealed_key, 'wraps', vault_private.wraps(who, dev.device_id));
end $$;

-- The first caller's key set stands, with the terms the person chose then. Everyone gets back the one
-- that stands.
create function public.vault_set_keys(key_id text, recovery text, card text, proof_hash text, terms text) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare acc vault_private.accounts := vault_private.caller(true, 'joined'); k vault_private.keys; here int;
begin
  insert into vault_private.keys (owner, key_id, recovery, card, proof_hash)
    values (acc.owner, vault_set_keys.key_id, vault_set_keys.recovery, vault_set_keys.card, vault_set_keys.proof_hash) on conflict do nothing;
  get diagnostics here = row_count;
  if here = 1 then
    update vault_private.accounts a set terms = vault_set_keys.terms where a.owner = acc.owner;
  end if;
  select * into k from vault_private.keys q where q.owner = acc.owner;
  return jsonb_build_object('key_id', k.key_id, 'recovery', k.recovery);
end $$;

-- `proof` is made from the account's key and says nothing about it. What is kept is its hash.
create function public.vault_prove(proof text, member text) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare acc vault_private.accounts := vault_private.caller(true, 'joined'); done int;
begin
  update vault_private.devices d set proven = true, member = vault_prove.member
    where d.owner = acc.owner and d.session_id = (auth.jwt() ->> 'session_id')::uuid and d.revoked_at is null
      and exists (select 1 from vault_private.keys k where k.owner = acc.owner
                  and k.proof_hash = encode(sha256(convert_to(vault_prove.proof, 'UTF8')), 'hex'));
  get diagnostics done = row_count;
  return jsonb_build_object('proven', done = 1);
end $$;

create function public.vault_devices() returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare acc vault_private.accounts := vault_private.caller(false, 'trusted');
begin
  return (select coalesce(jsonb_agg(jsonb_build_object('device_id', d.device_id, 'public_key', d.public_key,
      'added_at', d.added_at, 'member', d.member, 'proven', d.proven and d.revoked_at is null, 'waiting', not d.proven and d.revoked_at is null, 'revoked', d.revoked_at is not null) order by d.added_at), '[]')
    from vault_private.devices d where d.owner = acc.owner);
end $$;

-- What a device needs to seal a new key to the person's recovery key, and which key opens it.
create function public.vault_card() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare acc vault_private.accounts := vault_private.caller(false, 'trusted');
begin
  return (select jsonb_build_object('card', k.card, 'key_id', k.key_id) from vault_private.keys k where k.owner = acc.owner);
end $$;

-- `public_key` is the one the approving person saw, so a key swapped in between is not approved.
create function public.vault_approve(device_id uuid, public_key text, sealed_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare acc vault_private.accounts := vault_private.caller(true, 'trusted'); done int;
begin
  update vault_private.devices d set sealed_key = vault_approve.sealed_key
    where d.owner = acc.owner and d.device_id = vault_approve.device_id and d.public_key = vault_approve.public_key and d.revoked_at is null;
  get diagnostics done = row_count;
  return jsonb_build_object('approved', done = 1);
end $$;

create function public.vault_revoke(device_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare acc vault_private.accounts := vault_private.caller(true, 'trusted'); done int;
begin
  update vault_private.devices d set revoked_at = now(), sealed_key = null
    where d.owner = acc.owner and d.device_id = vault_revoke.device_id and d.revoked_at is null;
  get diagnostics done = row_count;
  if done = 1 then
    insert into vault_private.ledger (owner, what, detail)
      values (acc.owner, 'revoke', jsonb_build_object('device_id', vault_revoke.device_id));
    -- It knew the key. The next trusted device to sync makes another.
    update vault_private.accounts a set rotate = true
      where a.owner = acc.owner and exists (select 1 from vault_private.keys k where k.owner = acc.owner);
  end if;
  return jsonb_build_object('revoked', done = 1);
end $$;

-- Adds changes and says how many were new. The same change again adds nothing and is no error, so a lost
-- answer can be asked for again.
create function public.vault_push(generation bigint, changes jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  acc vault_private.accounts := vault_private.caller(true, 'reading');
  rules vault_private.settings;
  one jsonb;
  here bigint;
  added bigint := 0;
  next_link text;
begin
  if generation is distinct from acc.generation then
    return jsonb_build_object('person', acc.owner, 'generation', acc.generation, 'stale', true);
  end if;
  if jsonb_typeof(changes) is distinct from 'array' or jsonb_array_length(changes) > 500 then
    raise exception 'too_many' using errcode = '22023';
  end if;
  select * into rules from vault_private.settings;
  for one in select value from jsonb_array_elements(changes) loop
    if rules.sealed_only and (one ->> 'sealed')::boolean is distinct from true then
      raise exception 'not_sealed' using errcode = '22023';
    end if;
    next_link := encode(sha256(convert_to(acc.link || (one ->> 'id'), 'UTF8')), 'hex');
    insert into vault_private.changes (owner, seq, change_id, link, sealed, body)
      values (acc.owner, acc.head + 1, one ->> 'id', next_link, (one ->> 'sealed')::boolean, one ->> 'body')
      on conflict (owner, change_id) do nothing;
    get diagnostics here = row_count;
    if here = 1 then
      added := added + 1;
      acc.head := acc.head + 1;
      acc.link := next_link;
      acc.bytes := acc.bytes + octet_length(one ->> 'body');
    end if;
  end loop;
  if acc.bytes > rules.max_bytes then
    raise exception 'full' using errcode = '53100';
  end if;
  update vault_private.accounts a set head = acc.head, link = acc.link, bytes = acc.bytes where a.owner = acc.owner;
  return jsonb_build_object('person', acc.owner, 'generation', acc.generation, 'stale', false, 'head', acc.head, 'added', added);
end $$;

-- Changes after a number, and the link at that number. For a history that has moved on, the steps since,
-- with any new key that was sealed to this device. Asked with no generation, by a device that has none
-- yet, it answers for the present one.
create function public.vault_pull(generation bigint, after bigint, most int) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  acc vault_private.accounts := vault_private.caller(false, 'reading');
  about jsonb;
begin
  about := jsonb_build_object('person', acc.owner, 'generation', acc.generation, 'terms', acc.terms,
    'rotate', acc.rotate, 'deleting', acc.delete_after,
    'key_id', (select k.key_id from vault_private.keys k where k.owner = acc.owner));
  if generation <> acc.generation then
    return about || jsonb_build_object('stale', true, 'steps',
      (select coalesce(jsonb_agg(jsonb_build_object('generation', t.generation, 'kind', t.kind, 'step_id', t.step_id,
          'key_id', t.key_id, 'proof', t.proof, 'wrap', w.sealed) order by t.generation), '[]')
       from vault_private.steps t
       left join vault_private.step_keys w on w.owner = t.owner and w.generation = t.generation
         and w.device_id = vault_private.this_device(acc.owner)
       where t.owner = acc.owner and t.generation > vault_pull.generation));
  end if;
  if generation is null then
    -- It may have been let in before the present key was made.
    about := about || jsonb_build_object('wraps', vault_private.wraps(acc.owner, vault_private.this_device(acc.owner)));
  end if;
  return about || jsonb_build_object('stale', false, 'head', acc.head,
    'at', case when after = 0 then '' else (select c.link from vault_private.changes c where c.owner = acc.owner and c.seq = vault_pull.after) end,
    'changes',
    (select coalesce(jsonb_agg(jsonb_build_object('seq', c.seq, 'id', c.change_id, 'sealed', c.sealed, 'body', c.body) order by c.seq), '[]')
     from (select * from vault_private.changes x where x.owner = acc.owner and x.seq > vault_pull.after
           order by x.seq limit least(greatest(vault_pull.most, 1), 500)) c));
end $$;

-- Clears the history of one generation, once, and only when the caller has seen all of it (`seen`), so
-- nothing saved on another device goes unnoticed. The same clear again gives the same answer and clears
-- nothing; a clear of a generation already gone clears nothing either.
create function public.vault_reset(generation bigint, reset_id text, seen bigint, proof text, terms text) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  acc vault_private.accounts := vault_private.caller(true, 'trusted');
  step vault_private.steps;
begin
  select * into step from vault_private.steps t where t.owner = acc.owner and t.step_id = vault_reset.reset_id;
  if step.owner is null and generation = acc.generation then
    if seen is distinct from acc.head then
      return jsonb_build_object('person', acc.owner, 'generation', acc.generation, 'behind', true);
    end if;
    insert into vault_private.steps (owner, generation, step_id, kind, key_id, proof)
      values (acc.owner, acc.generation + 1, vault_reset.reset_id, 'clear',
        (select k.key_id from vault_private.keys k where k.owner = acc.owner), vault_reset.proof)
      returning * into step;
    delete from vault_private.changes c where c.owner = acc.owner;
    delete from vault_private.drafts c where c.owner = acc.owner;
    update vault_private.accounts a set generation = step.generation, head = 0, link = '', bytes = 0, terms = vault_reset.terms
      where a.owner = acc.owner;
    insert into vault_private.ledger (owner, what, detail)
      values (acc.owner, 'step', to_jsonb(step) || jsonb_build_object('terms', vault_reset.terms));
    acc.generation := step.generation;
  end if;
  return jsonb_build_object('person', acc.owner, 'generation', acc.generation, 'made', step.generation);
end $$;

-- One page of a rewrite, from `first`. The same page again replaces itself. A device has one at a time.
create function public.vault_draft(draft_id uuid, first bigint, changes jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  acc vault_private.accounts := vault_private.caller(true, 'trusted');
  rules vault_private.settings;
begin
  if jsonb_typeof(changes) is distinct from 'array' or jsonb_array_length(changes) > 500 or first is null or first < 1 then
    raise exception 'too_many' using errcode = '22023';
  end if;
  select * into rules from vault_private.settings;
  if rules.sealed_only and exists (select 1 from jsonb_array_elements(changes) x where (x.value ->> 'sealed')::boolean is distinct from true) then
    raise exception 'not_sealed' using errcode = '22023';
  end if;
  delete from vault_private.drafts c where c.owner = acc.owner and c.draft_id <> vault_draft.draft_id;
  insert into vault_private.drafts (owner, draft_id, seq, change_id, sealed, body)
    select acc.owner, vault_draft.draft_id, first + x.ordinality - 1, x.value ->> 'id', (x.value ->> 'sealed')::boolean, x.value ->> 'body'
    from jsonb_array_elements(changes) with ordinality x
    on conflict (owner, draft_id, seq) do update set change_id = excluded.change_id, sealed = excluded.sealed, body = excluded.body;
  if (select sum(octet_length(c.body)) from vault_private.drafts c where c.owner = acc.owner) > rules.max_bytes then
    raise exception 'full' using errcode = '53100';
  end if;
  return jsonb_build_object('person', acc.owner);
end $$;

-- Puts a draft in the log's place, all at once: the old log is gone when this returns. Only when the
-- caller had read all of it (`seen`) and the draft is whole (`many`). `key`, when there is a new one,
-- comes with what every device that keeps its place needs; a device it does not name is no longer
-- trusted.
--
-- `lost` is for a server put back from a backup, which is behind the caller: the steps it no longer
-- has, from the caller's own copy. Devices check their signatures as always.
create function public.vault_rewrite(generation bigint, seen bigint, step_id text, draft_id uuid, many bigint,
  proof text, terms text, key jsonb, lost jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  acc vault_private.accounts := vault_private.caller(true, 'trusted');
  step vault_private.steps;
  one record;
  last_link text := '';
  behind boolean := false;
begin
  select * into step from vault_private.steps t where t.owner = acc.owner and t.step_id = vault_rewrite.step_id;
  if step.owner is not null then
    return jsonb_build_object('person', acc.owner, 'generation', acc.generation, 'made', step.generation);
  end if;
  if generation > acc.generation and jsonb_typeof(lost) = 'array' and jsonb_array_length(lost) <= 10000 then
    behind := true;
    insert into vault_private.steps (owner, generation, step_id, kind, key_id, proof)
      select acc.owner, (x.value ->> 'generation')::bigint, x.value ->> 'step_id', x.value ->> 'kind', x.value ->> 'key_id', x.value ->> 'proof'
      from jsonb_array_elements(lost) x
      where (x.value ->> 'generation')::bigint > acc.generation and (x.value ->> 'generation')::bigint <= vault_rewrite.generation
      on conflict do nothing;
  elsif generation is distinct from acc.generation or seen is distinct from acc.head then
    return jsonb_build_object('person', acc.owner, 'generation', acc.generation, 'behind', true);
  end if;
  if (select count(*) from vault_private.drafts c where c.owner = acc.owner and c.draft_id = vault_rewrite.draft_id and c.seq <= many) is distinct from many
     or (select count(*) from vault_private.drafts c where c.owner = acc.owner and c.draft_id = vault_rewrite.draft_id) is distinct from many then
    raise exception 'not_whole' using errcode = '22023';
  end if;
  -- After a revoke only a new key will do.
  if acc.rotate and key is null then
    raise exception 'needs_a_new_key' using errcode = '22023';
  end if;
  if key is not null then
    insert into vault_private.keys (owner, key_id, recovery, card, proof_hash)
      values (acc.owner, key ->> 'key_id', key ->> 'recovery', key ->> 'card', key ->> 'proof_hash')
      on conflict (owner) do update set key_id = excluded.key_id, recovery = excluded.recovery, card = excluded.card, proof_hash = excluded.proof_hash;
    update vault_private.devices d set proven = false, member = null, sealed_key = null where d.owner = acc.owner;
    for one in select x.key as device, x.value as v from jsonb_each(key -> 'devices') x loop
      update vault_private.devices d set proven = true, member = one.v ->> 'member'
        where d.owner = acc.owner and d.device_id = one.device::uuid and d.revoked_at is null;
      if found then
        insert into vault_private.step_keys (owner, generation, device_id, sealed)
          values (acc.owner, vault_rewrite.generation + 1, one.device::uuid, one.v ->> 'sealed');
      end if;
    end loop;
  end if;
  insert into vault_private.steps (owner, generation, step_id, kind, key_id, proof)
    values (acc.owner, vault_rewrite.generation + 1, vault_rewrite.step_id, 'rewrite',
      (select k.key_id from vault_private.keys k where k.owner = acc.owner), vault_rewrite.proof)
    returning * into step;
  delete from vault_private.changes c where c.owner = acc.owner;
  for one in select * from vault_private.drafts c where c.owner = acc.owner and c.draft_id = vault_rewrite.draft_id order by c.seq loop
    last_link := encode(sha256(convert_to(last_link || one.change_id, 'UTF8')), 'hex');
    insert into vault_private.changes (owner, seq, change_id, link, sealed, body)
      values (acc.owner, one.seq, one.change_id, last_link, one.sealed, one.body);
  end loop;
  delete from vault_private.drafts c where c.owner = acc.owner;
  update vault_private.accounts a set generation = step.generation, head = many, link = last_link, terms = vault_rewrite.terms,
      rotate = a.rotate and key is null,
      bytes = (select coalesce(sum(octet_length(c.body)), 0) from vault_private.changes c where c.owner = acc.owner)
    where a.owner = acc.owner;
  -- What the next clear needs to be replayed over an older backup.
  insert into vault_private.ledger (owner, what, detail)
    values (acc.owner, 'step', to_jsonb(step) || jsonb_build_object('key', key, 'terms', vault_rewrite.terms));
  return jsonb_build_object('person', acc.owner, 'generation', step.generation, 'made', step.generation, 'caught_up', behind);
end $$;

-- Whether the caller signed in within the last ten minutes. A refreshed token is new, but the sign-in
-- behind it is not.
create function vault_private.just_signed_in() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(max((m ->> 'timestamp')::bigint) >= extract(epoch from now()) - 600, false)
    from jsonb_array_elements(case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr' else '[]' end) m
    where jsonb_typeof(m) = 'object'
$$;

create function vault_private.delete_now(who uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from vault_private.ledger l where l.owner = who;
  insert into vault_private.ledger (owner, what) values (who, 'delete');
  delete from auth.users u where u.id = who;
end $$;

-- Deletes the account and everything of it. At once from a device that is trusted: one that holds the
-- key, or, where the account has none, one that has been on it for a week. Anyone else who can sign in,
-- a person who lost every device or someone who learned a password, sets a day a week from now, and
-- every trusted device is told and can stop it. Asking again does not move the day.
create function public.vault_delete_account() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  who uuid;
  acc vault_private.accounts;
  has_key boolean;
begin
  select * into acc from vault_private.accounts a where a.owner = auth.uid() for update;
  who := vault_private.person();
  if not vault_private.just_signed_in() then
    raise exception 'sign_in_again' using errcode = '28000';
  end if;
  has_key := exists (select 1 from vault_private.keys k where k.owner = who);
  if acc.owner is null or not exists (select 1 from vault_private.changes c where c.owner = who) and not has_key
     or exists (select 1 from vault_private.devices d where d.owner = who and d.revoked_at is null
                and d.session_id = (auth.jwt() ->> 'session_id')::uuid
                and (d.proven or not has_key and d.added_at < now() - interval '7 days')) then
    perform vault_private.delete_now(who);
    return jsonb_build_object('deleted', true);
  end if;
  update vault_private.accounts a set delete_after = coalesce(a.delete_after, now() + interval '7 days')
    where a.owner = who returning * into acc;
  return jsonb_build_object('deleted', false, 'after', acc.delete_after);
end $$;

create function public.vault_keep_account() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare acc vault_private.accounts := vault_private.caller(true, 'trusted');
begin
  update vault_private.accounts a set delete_after = null where a.owner = acc.owner;
  return jsonb_build_object('kept', true);
end $$;

-- Deletes the accounts whose day has come. The service runs this, not a client.
create function vault_private.delete_due() returns bigint
language plpgsql security definer set search_path = '' as $$
declare one record; done bigint := 0;
begin
  for one in select a.owner from vault_private.accounts a where a.delete_after <= now() for update loop
    perform vault_private.delete_now(one.owner);
    done := done + 1;
  end loop;
  return done;
end $$;

-- Run over a restored backup before it is opened, with the ledger that was kept apart from it. What was
-- deleted, revoked or cleared since stays so. A rewrite cannot be put back, since its content was not in
-- the backup: a device that has the history brings the server forward (`vault_rewrite`, `lost`).
create function vault_private.replay(kept jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  one record; upto record; many_deleted bigint := 0; many_revoked bigint := 0; many_cleared bigint := 0; here bigint;
begin
  for one in select distinct (x.value ->> 'owner')::uuid as owner from jsonb_array_elements(kept) x where x.value ->> 'what' = 'delete' loop
    delete from auth.users u where u.id = one.owner;
    get diagnostics here = row_count;
    many_deleted := many_deleted + here;
  end loop;
  for one in select (x.value ->> 'owner')::uuid as owner, (x.value #>> '{detail,device_id}')::uuid as device, (x.value ->> 'at')::timestamptz as at
             from jsonb_array_elements(kept) x where x.value ->> 'what' = 'revoke' loop
    update vault_private.devices d set revoked_at = one.at, sealed_key = null
      where d.owner = one.owner and d.device_id = one.device and d.revoked_at is null;
    get diagnostics here = row_count;
    many_revoked := many_revoked + here;
    update vault_private.accounts a set rotate = true
      where a.owner = one.owner and here = 1 and exists (select 1 from vault_private.keys k where k.owner = one.owner);
  end loop;
  -- For each account cleared since the backup: every step up to its last clear, and an empty log.
  for upto in select a.owner, a.generation as was, max((x.value #>> '{detail,generation}')::bigint) as clear
              from jsonb_array_elements(kept) x join vault_private.accounts a on a.owner = (x.value ->> 'owner')::uuid
              where x.value ->> 'what' = 'step' and x.value #>> '{detail,kind}' = 'clear'
                and (x.value #>> '{detail,generation}')::bigint > a.generation
              group by a.owner, a.generation loop
    for one in select x.value -> 'detail' as d from jsonb_array_elements(kept) x
               where x.value ->> 'what' = 'step' and (x.value ->> 'owner')::uuid = upto.owner
                 and (x.value #>> '{detail,generation}')::bigint > upto.was and (x.value #>> '{detail,generation}')::bigint <= upto.clear
               order by (x.value #>> '{detail,generation}')::bigint loop
      insert into vault_private.steps (owner, generation, step_id, kind, key_id, proof)
        values (upto.owner, (one.d ->> 'generation')::bigint, one.d ->> 'step_id', one.d ->> 'kind', one.d ->> 'key_id', one.d ->> 'proof')
        on conflict do nothing;
      if jsonb_typeof(one.d -> 'key') = 'object' then
        update vault_private.keys k set key_id = one.d #>> '{key,key_id}', recovery = one.d #>> '{key,recovery}',
          card = one.d #>> '{key,card}', proof_hash = one.d #>> '{key,proof_hash}' where k.owner = upto.owner;
        update vault_private.devices d set proven = false, member = null, sealed_key = null where d.owner = upto.owner;
        update vault_private.devices d set proven = true, member = x.value ->> 'member'
          from jsonb_each(one.d #> '{key,devices}') x where d.owner = upto.owner and d.device_id = x.key::uuid and d.revoked_at is null;
        insert into vault_private.step_keys (owner, generation, device_id, sealed)
          select upto.owner, (one.d ->> 'generation')::bigint, x.key::uuid, x.value ->> 'sealed' from jsonb_each(one.d #> '{key,devices}') x
          on conflict do nothing;
        update vault_private.accounts a set rotate = false where a.owner = upto.owner;
      end if;
      update vault_private.accounts a set terms = one.d ->> 'terms' where a.owner = upto.owner;
    end loop;
    delete from vault_private.changes c where c.owner = upto.owner;
    delete from vault_private.drafts c where c.owner = upto.owner;
    update vault_private.accounts a set generation = upto.clear, head = 0, link = '', bytes = 0 where a.owner = upto.owner;
    many_cleared := many_cleared + 1;
  end loop;
  insert into vault_private.ledger (at, owner, what, detail)
    select (x.value ->> 'at')::timestamptz, (x.value ->> 'owner')::uuid, x.value ->> 'what', x.value -> 'detail'
    from jsonb_array_elements(kept) x
    where not exists (select 1 from vault_private.ledger l where l.owner = (x.value ->> 'owner')::uuid
                      and l.what = x.value ->> 'what' and l.detail = x.value -> 'detail');
  return jsonb_build_object('deleted', many_deleted, 'revoked', many_revoked, 'cleared', many_cleared);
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
