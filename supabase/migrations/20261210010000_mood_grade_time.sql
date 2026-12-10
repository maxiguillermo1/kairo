-- A day's grade keeps its own time too (audit row 71, docs/engineering/SYNC_DESIGN.md §21).
--
-- A mood row's grade (mood, created_at_ms) took its time from updated_at_ms, the day's time, which a
-- save moves on any change. A phone that never got another phone's newer grade sent its own older
-- grade with that time when it changed only the note, and keep_newer_mood_parts() kept it. Each part
-- of a day now keeps its newer value by its own time:
--   the day (updated_at_ms, deleted_at): whether it exists, as of its newest change or delete;
--   the grade (mood, created_at_ms, mood_at_ms);
--   the note (note, note_at_ms), as before (20261207070000).
-- A delete clears the note as of the delete and keeps the grade it removed. A phone uploads the
-- tombstone with that grade and its time, or with mood_at_ms 0 when it has none, which never wins. A
-- later change from another phone brings the day back, with the newest grade any phone chose. Equal
-- times keep the incoming part, so a retried upload still applies.
--
-- Phones send mood_at_ms with every row. A build from before this migration leaves it out, so its
-- upload keeps the stored grade time and, at that equal time, replaces the grade as before. Update
-- the app on every phone when this goes live.

alter table public.mood_entries add column if not exists mood_at_ms bigint not null default 0;

create or replace function public.keep_newer_mood_parts()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if pg_catalog.current_setting('kairo.removing_journal_notes', true) = 'on' then
    return new;
  end if;
  if new.updated_at_ms < old.updated_at_ms then
    new.updated_at_ms := old.updated_at_ms;
    new.deleted_at := old.deleted_at;
  end if;
  if new.mood_at_ms < old.mood_at_ms then
    new.mood := old.mood;
    new.created_at_ms := old.created_at_ms;
    new.mood_at_ms := old.mood_at_ms;
  end if;
  if new.note_at_ms < old.note_at_ms then
    new.note := old.note;
    new.note_at_ms := old.note_at_ms;
  end if;
  -- Nothing newer: skip the write, so the row's changed_xid stays and no phone reads it again.
  if (new.mood, new.mood_at_ms, new.note, new.note_at_ms, new.created_at_ms, new.updated_at_ms, new.deleted_at)
     is not distinct from
     (old.mood, old.mood_at_ms, old.note, old.note_at_ms, old.created_at_ms, old.updated_at_ms, old.deleted_at) then
    return null;
  end if;
  return new;
end;
$$;

-- Rows from before: a live row's grade was written when the row was. This runs after the new rule,
-- because the old one skipped any write that changed none of its columns, and mood_at_ms wasn't one.
-- A tombstone's grade was the placeholder 'F', so it keeps 0, which never wins. Each backfilled row is
-- read again by the next pull, once; phones already read a grade without a time as the row's.
update public.mood_entries
   set mood_at_ms = updated_at_ms
 where mood_at_ms = 0 and deleted_at is null;

-- Under the old rule this backfill changes nothing and reports no error, so fail the migration instead.
do $$
begin
  if exists (select 1 from public.mood_entries where mood_at_ms = 0 and deleted_at is null) then
    raise exception 'mood_at_ms backfill skipped rows: keep_newer_mood_parts() must compare mood_at_ms before the backfill runs';
  end if;
end
$$;
