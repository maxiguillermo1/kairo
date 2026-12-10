-- A goal's fields keep their own time (audit row 72, docs/engineering/SYNC_DESIGN.md §22).
--
-- A goal row kept or lost the whole upload by updated_at_ms (keep_newer_row(), 20261207030000), and
-- a log moved that time. A phone that hadn't heard of another phone's change to a goal (its length,
-- paused or not) logged a day and sent its older copy of the goal with the log's time, and the
-- database kept it. Each part of a goal row now keeps its newer value by its own time:
--   whether the goal exists (updated_at_ms, deleted_at), as of its newest change, log or delete;
--   its fields (payload_json, fields_at_ms), as of the newest change to them; a log doesn't move it.
-- A delete keeps the fields it removed: a phone uploads the tombstone with fields_at_ms 0, which
-- never wins. A later change or log from another phone brings the goal back, with the newest fields
-- any phone chose. Equal times keep the incoming part, so a retried upload still applies. Days
-- (goal_progress) keep the newer row each, as before.
--
-- Phones send fields_at_ms with every goal row. A build from before this migration leaves it out, so
-- its upload keeps the stored fields time and, at that equal time, replaces the fields as before.
-- Update the app on every phone when this goes live.

alter table public.goals add column if not exists fields_at_ms bigint not null default 0;

create or replace function public.keep_newer_goal_parts()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.updated_at_ms < old.updated_at_ms then
    new.updated_at_ms := old.updated_at_ms;
    new.deleted_at := old.deleted_at;
  end if;
  if new.fields_at_ms < old.fields_at_ms then
    new.payload_json := old.payload_json;
    new.fields_at_ms := old.fields_at_ms;
  end if;
  -- Nothing newer: skip the write, so the row's changed_xid stays and no phone reads it again.
  if (new.payload_json, new.fields_at_ms, new.updated_at_ms, new.deleted_at)
     is not distinct from
     (old.payload_json, old.fields_at_ms, old.updated_at_ms, old.deleted_at) then
    return null;
  end if;
  return new;
end;
$$;

drop trigger if exists goals_keep_newer on public.goals;
create trigger goals_keep_newer
  before update on public.goals
  for each row execute function public.keep_newer_goal_parts();

-- Goals from before: a live goal's fields changed when its row did. This runs after the new rule,
-- which compares fields_at_ms; the old rule kept any write at an equal time, so the order matters
-- less here than for moods (20261210010000), but the check below holds either way. A tombstone keeps
-- 0, which never wins. The next pull reads each backfilled goal once more.
update public.goals
   set fields_at_ms = updated_at_ms
 where fields_at_ms = 0 and deleted_at is null;

do $$
begin
  if exists (select 1 from public.goals where fields_at_ms = 0 and deleted_at is null) then
    raise exception 'fields_at_ms backfill skipped goals';
  end if;
end
$$;
