-- A goal's status, its length and its details keep their own times (audit row 77,
-- docs/engineering/SYNC_DESIGN.md §26).
--
-- A goal's fields kept one time between them (fields_at_ms, 20261210020000), so a change to one on a
-- phone that missed the other phone's change to another sent its older copy of that one: pausing on
-- one phone and changing the length on the other kept only the later change, and a length change on
-- a phone holding an older title brought the older title back.
--
-- Each part of a goal now carries its own time inside payload_json: its status with when it completed
-- or paused (status, completedAt, archivedAt; statusAt), its length (durationDays; lengthAt), and its
-- details, set when it is made (type, title, category, customCategory, accentColor, progress,
-- reminder, milestones, notes; detailsAt). A part without a time counts as changed at the row's
-- fields_at_ms, so a goal from a build from before keeps its parts together, as it did. The rest of
-- the payload comes from the side whose fields changed last, as before; each part then takes the newer
-- side's values and time, whichever side the rest came from. Equal times keep the incoming part.
-- Whether the goal exists keeps its newer value, as before. No column changes.

create or replace function public.keep_newer_goal_parts()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  part record;
  key text;
  old_has boolean;
  new_has boolean;
  old_at bigint;
  new_at bigint;
  source jsonb;
  merged jsonb;
begin
  if new.updated_at_ms < old.updated_at_ms then
    new.updated_at_ms := old.updated_at_ms;
    new.deleted_at := old.deleted_at;
  end if;
  merged := case when new.fields_at_ms < old.fields_at_ms then old.payload_json else new.payload_json end;
  -- Each part takes the newer side's values and time, whichever side the other fields came from.
  for part in select * from (values
      (array['status', 'completedAt', 'archivedAt'], 'statusAt'),
      (array['durationDays'], 'lengthAt'),
      (array['type', 'title', 'category', 'customCategory', 'accentColor', 'progress', 'reminder', 'milestones', 'notes'], 'detailsAt')) as p(keys, at) loop
    old_has := coalesce(old.payload_json, '{}'::jsonb) ?| part.keys;
    new_has := coalesce(new.payload_json, '{}'::jsonb) ?| part.keys;
    continue when not (old_has or new_has);
    old_at := case when old_has then coalesce(nullif((old.payload_json ->> part.at)::bigint, 0), old.fields_at_ms, 0) else 0 end;
    new_at := case when new_has then coalesce(nullif((new.payload_json ->> part.at)::bigint, 0), new.fields_at_ms, 0) else 0 end;
    source := case when new_has and (not old_has or new_at >= old_at) then new.payload_json else old.payload_json end;
    foreach key in array part.keys loop
      if source ? key then
        merged := merged || jsonb_build_object(key, source -> key);
      end if;
    end loop;
    merged := merged || jsonb_build_object(part.at, greatest(old_at, new_at));
  end loop;
  new.payload_json := merged;
  if new.fields_at_ms < old.fields_at_ms then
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
