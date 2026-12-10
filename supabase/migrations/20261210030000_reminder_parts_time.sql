-- A reminder's parts keep their own times (audit row 74, docs/engineering/SYNC_DESIGN.md §23).
--
-- A reminder row kept or lost the whole upload by updated_at_ms (keep_newer_row(), 20261207040000).
-- A phone that hadn't heard of the other phone's change to one part of a reminder (done, its time of
-- day) sent its older copy of that part with a change to another part, and the database kept it. A
-- reorder rewrites every open reminder of a day, so it undid any of them marked done on the other phone.
--
-- Each part now carries its own time inside item_json: done (doneAt), reminderMinutes (remindAt) and
-- sortIndex (orderAt); one without a time reads as set when the reminder was made (createdAt), as on
-- the phone (src/lib/todos/reminderParts.js). Whether the reminder exists (updated_at_ms, deleted_at)
-- keeps its newer value, and the item's other fields come from that newer side. Phones send, as
-- updated_at_ms, when the reminder last changed in a way that keeps it: made, done or not, a time; not
-- a reorder, so a reorder can't bring back a reminder another phone deleted. A delete carries the
-- reminder it removed, with its parts. Equal times keep the incoming part, so a retried upload still
-- applies. No column changes, so builds from before keep working, without part times.

create or replace function public.keep_newer_reminder_parts()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  incoming_older boolean := new.updated_at_ms < old.updated_at_ms;
  merged jsonb;
  part record;
  new_at bigint;
  old_at bigint;
begin
  if incoming_older then
    new.updated_at_ms := old.updated_at_ms;
    new.deleted_at := old.deleted_at;
    merged := coalesce(new.item_json, '{}'::jsonb) || coalesce(old.item_json, '{}'::jsonb);
  else
    merged := coalesce(old.item_json, '{}'::jsonb) || coalesce(new.item_json, '{}'::jsonb);
  end if;
  -- Each part takes the newer side's value and time, whichever side the other fields came from.
  for part in select * from (values ('done', 'doneAt'), ('reminderMinutes', 'remindAt'), ('sortIndex', 'orderAt')) as p(key, at) loop
    new_at := coalesce(nullif((new.item_json ->> part.at)::bigint, 0), (new.item_json ->> 'createdAt')::bigint, 0);
    old_at := coalesce(nullif((old.item_json ->> part.at)::bigint, 0), (old.item_json ->> 'createdAt')::bigint, 0);
    if coalesce(old.item_json, '{}'::jsonb) ? part.key and (not (coalesce(new.item_json, '{}'::jsonb) ? part.key) or new_at < old_at) then
      merged := merged || jsonb_build_object(part.key, old.item_json -> part.key, part.at, old.item_json -> part.at);
    elsif coalesce(new.item_json, '{}'::jsonb) ? part.key then
      merged := merged || jsonb_build_object(part.key, new.item_json -> part.key, part.at, new.item_json -> part.at);
    end if;
  end loop;
  new.item_json := merged;
  -- Nothing newer: skip the write, so the row's changed_xid stays and no phone reads it again.
  if (new.item_json, new.updated_at_ms, new.deleted_at, new.date)
     is not distinct from
     (old.item_json, old.updated_at_ms, old.deleted_at, old.date) then
    return null;
  end if;
  return new;
end;
$$;

drop trigger if exists reminder_items_keep_newer on public.reminder_items;
create trigger reminder_items_keep_newer
  before update on public.reminder_items
  for each row execute function public.keep_newer_reminder_parts();
