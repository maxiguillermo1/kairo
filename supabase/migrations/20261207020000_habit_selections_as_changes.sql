-- Audit row 44: habit check-offs sync as changes (docs/engineering/SYNC_DESIGN.md §10).
--
-- A cleared check-off stays as a row with `deleted_at` set and `updated_at_ms` the time it was
-- cleared, so a phone that still has an older copy can't add it back. The cloud keeps the newer of
-- two phones' changes to a check-off with the same rule as mood entries (row 43), which this
-- migration turns into one function for every table that syncs records.

alter table public.habit_selections add column if not exists deleted_at timestamptz;

create or replace function public.keep_newer_row()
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

drop trigger if exists habit_selections_keep_newer on public.habit_selections;
create trigger habit_selections_keep_newer
  before update on public.habit_selections
  for each row execute function public.keep_newer_row();

drop trigger if exists mood_entries_keep_newer on public.mood_entries;
create trigger mood_entries_keep_newer
  before update on public.mood_entries
  for each row execute function public.keep_newer_row();

drop function if exists public.keep_newer_mood_entry();
