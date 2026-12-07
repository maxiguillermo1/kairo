-- Gate 8: sync downloads only the rows that changed since its last pull
-- (docs/engineering/SYNC_DESIGN.md §14).
--
-- Every synced row records the transaction that last wrote it (`changed_xid`), set here and never by
-- the client. A pull first asks for the watermark: the oldest transaction still in progress. Every
-- transaction older than it has committed or rolled back (PostgreSQL docs §9.28.8), and xid8 values
-- increase strictly monotonically and are never reused. The pull then reads the rows changed at or
-- after its previous watermark, and keeps the new one for next time. A row whose transaction commits
-- after a later one's is read on the next pull instead of skipped. Rows can be read twice; the merges
-- don't mind.

create or replace function public.touch_changed_xid() returns trigger
language plpgsql as $$
begin
  new.changed_xid := pg_current_xact_id();
  return new;
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array['mood_entries', 'habit_selections', 'goals', 'goal_progress', 'reminder_items', 'setting_items'] loop
    execute format('alter table public.%I add column if not exists changed_xid xid8 not null default pg_current_xact_id()', t);
    execute format('drop trigger if exists %I on public.%I', t || '_changed_xid', t);
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.touch_changed_xid()', t || '_changed_xid', t);
    execute format('create index if not exists %I on public.%I (user_id, changed_xid)', t || '_user_changed', t);
  end loop;
end;
$$;

-- The watermark, as text so a client never rounds it. It names no user and no row: only how far the
-- database's transactions have come.
create or replace function public.sync_watermark() returns text
language sql volatile set search_path = '' as $$
  select pg_catalog.pg_snapshot_xmin(pg_catalog.pg_current_snapshot())::text
$$;

revoke all on function public.sync_watermark() from public;
revoke all on function public.sync_watermark() from anon;
grant execute on function public.sync_watermark() to authenticated;
