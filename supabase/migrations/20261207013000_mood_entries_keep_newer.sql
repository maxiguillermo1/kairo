-- Audit row 43: when two phones upload the same day, the cloud keeps the newer change.
--
-- A phone decides at pull time whether its queued change is stale, then uploads it a round trip
-- later, so another phone's later change can land in between. Only the database can order the two
-- writes. An upsert reaches this trigger on its UPDATE path, and returning null skips the update
-- for that row (PostgreSQL docs, "Overview of Trigger Behavior"). The upsert still succeeds, and
-- the phone's next pull brings the newer row back. A delete is a row with its own time, so the
-- same rule orders deletes and edits. Equal times keep the incoming row, so a retried upload still
-- applies.

create or replace function public.keep_newer_mood_entry()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.updated_at_ms < old.updated_at_ms then
    return null;
  end if;
  return new;
end;
$$;

drop trigger if exists mood_entries_keep_newer on public.mood_entries;
create trigger mood_entries_keep_newer
  before update on public.mood_entries
  for each row execute function public.keep_newer_mood_entry();
