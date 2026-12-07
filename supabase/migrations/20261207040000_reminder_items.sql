-- Audit row 46: reminders sync as items (docs/engineering/SYNC_DESIGN.md §12).
--
-- A reminder day used to upload as one snapshot stamped with the upload time, so the phone that
-- synced last replaced the other phone's reminders for that day. Each reminder is now its own row,
-- with the time it last changed, and a deleted one stays as a tombstone. The keep-newer rule orders
-- two phones' changes to the same reminder, as for mood entries, check-offs and goals.

create table if not exists public.reminder_items (
  user_id uuid not null references auth.users (id) on delete cascade,
  id text not null,
  date date not null,
  item_json jsonb not null,
  updated_at_ms bigint not null,
  deleted_at timestamptz,
  primary key (user_id, id)
);

create index if not exists reminder_items_user_updated
  on public.reminder_items (user_id, updated_at_ms desc);

alter table public.reminder_items enable row level security;

drop policy if exists "reminder_items_all_own" on public.reminder_items;
create policy "reminder_items_all_own"
  on public.reminder_items for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop trigger if exists reminder_items_keep_newer on public.reminder_items;
create trigger reminder_items_keep_newer
  before update on public.reminder_items
  for each row execute function public.keep_newer_row();

-- Reminders already in the cloud as day snapshots become items, at the time their day was uploaded.
insert into public.reminder_items (user_id, id, date, item_json, updated_at_ms)
select d.user_id, item->>'id', d.date, item, d.updated_at_ms
from public.task_day_items d, jsonb_array_elements(d.items_json) as item
where jsonb_typeof(d.items_json) = 'array' and item ? 'id'
on conflict (user_id, id) do nothing;
