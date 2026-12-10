-- Which habits are tracked keeps the newer switch, habit by habit (audit row 76,
-- docs/engineering/SYNC_DESIGN.md §25).
--
-- The tracked-habits row held the whole list, stamped with the upload time, and every upload replaced
-- it. A phone that switched a habit before it pulled the other phone's switch sent its list without
-- that switch, and undid it on both phones.
--
-- habit_times keeps when each habit was last switched on or off ({ habit_id: ms }); a habit never
-- switched has no time. Each habit takes the side with the newer switch, and its time; equal times
-- keep the incoming side, so a retried upload still applies. An upload without habit_times, from a
-- build from before, keeps the stored times (PostgREST leaves out a column the request doesn't send),
-- so it replaces the list as it always did. An upload that changes no habit is skipped.

alter table public.tracked_habits
  add column if not exists habit_times jsonb not null default '{}'::jsonb;

create or replace function public.keep_newer_tracked_habits()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  habit text;
  old_at bigint;
  new_at bigint;
  ids jsonb := '[]'::jsonb;
  times jsonb := '{}'::jsonb;
begin
  for habit in
    select h from (
      select jsonb_object_keys(coalesce(old.habit_times, '{}'::jsonb)) as h
      union select jsonb_object_keys(coalesce(new.habit_times, '{}'::jsonb))
      union select jsonb_array_elements_text(coalesce(old.habit_ids, '[]'::jsonb))
      union select jsonb_array_elements_text(coalesce(new.habit_ids, '[]'::jsonb))
    ) as habits
    order by h
  loop
    old_at := coalesce((old.habit_times ->> habit)::bigint, 0);
    new_at := coalesce((new.habit_times ->> habit)::bigint, 0);
    if (case when new_at >= old_at then coalesce(new.habit_ids, '[]'::jsonb) ? habit
             else coalesce(old.habit_ids, '[]'::jsonb) ? habit end) then
      ids := ids || to_jsonb(habit);
    end if;
    if greatest(old_at, new_at) > 0 then
      times := times || jsonb_build_object(habit, greatest(old_at, new_at));
    end if;
  end loop;
  -- No habit changes: skip the write.
  if times = coalesce(old.habit_times, '{}'::jsonb)
     and ids = (select coalesce(jsonb_agg(e order by e), '[]'::jsonb) from jsonb_array_elements_text(coalesce(old.habit_ids, '[]'::jsonb)) as e) then
    return null;
  end if;
  new.habit_ids := ids;
  new.habit_times := times;
  new.updated_at_ms := greatest(old.updated_at_ms, new.updated_at_ms);
  return new;
end;
$$;

drop trigger if exists tracked_habits_keep_newer on public.tracked_habits;
create trigger tracked_habits_keep_newer
  before update on public.tracked_habits
  for each row execute function public.keep_newer_tracked_habits();
