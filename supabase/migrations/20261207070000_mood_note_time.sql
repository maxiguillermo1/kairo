-- A day's note keeps its own time (docs/DECISIONS.md § 20; audit rows 51, 52 and 53).
--
-- A mood row has two parts: the grade (mood, created_at_ms, updated_at_ms, deleted_at) and the note
-- (note, note_at_ms). They can change on different phones: a phone with Sync journal notes off
-- uploads the grade only, and a save moves note_at_ms only when it changes the note's text. The
-- shared keep_newer_row() trigger (20261207020000) kept or dropped the whole row by updated_at_ms,
-- so a grade change carried an older or empty note over a newer one. Mood rows now get their own
-- rule, under the same trigger name, so it still runs after mood_entries_changed_xid (triggers on
-- one event fire in name order). Each part keeps its newer value. An upload without the note
-- columns leaves them as they are, because an upsert updates only the columns it sends. Equal times
-- keep the incoming part, so a retried upload still applies.
--
-- note_at_ms 0 means no note was ever written. remove_journal_notes() sets every note of the caller
-- back to that, which is how turning Sync journal notes off empties the cloud. Phones keep their
-- notes: a phone's note with a time is newer than 0, so a pull never replaces it, and turning note
-- sync on again uploads it.

alter table public.mood_entries add column if not exists note_at_ms bigint not null default 0;

-- Rows from before: a note was written when its row was, and a delete cleared the note when it happened.
update public.mood_entries
   set note_at_ms = updated_at_ms
 where note_at_ms = 0 and (note <> '' or deleted_at is not null);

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
    new.mood := old.mood;
    new.created_at_ms := old.created_at_ms;
    new.updated_at_ms := old.updated_at_ms;
    new.deleted_at := old.deleted_at;
  end if;
  if new.note_at_ms < old.note_at_ms then
    new.note := old.note;
    new.note_at_ms := old.note_at_ms;
  end if;
  -- Nothing newer: skip the write, so the row's changed_xid stays and no phone reads it again.
  if (new.mood, new.note, new.note_at_ms, new.created_at_ms, new.updated_at_ms, new.deleted_at)
     is not distinct from
     (old.mood, old.note, old.note_at_ms, old.created_at_ms, old.updated_at_ms, old.deleted_at) then
    return null;
  end if;
  return new;
end;
$$;

drop trigger if exists mood_entries_keep_newer on public.mood_entries;
create trigger mood_entries_keep_newer
  before update on public.mood_entries
  for each row execute function public.keep_newer_mood_parts();

-- Turning Sync journal notes off. Runs as the caller, so row-level security limits it to their rows.
create or replace function public.remove_journal_notes()
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform pg_catalog.set_config('kairo.removing_journal_notes', 'on', true);
  update public.mood_entries
     set note = '', note_at_ms = 0
   where user_id = (select auth.uid()) and note <> '';
  perform pg_catalog.set_config('kairo.removing_journal_notes', 'off', true);
end;
$$;

revoke all on function public.remove_journal_notes() from public;
revoke all on function public.remove_journal_notes() from anon;
grant execute on function public.remove_journal_notes() to authenticated;
