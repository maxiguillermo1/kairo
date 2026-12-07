-- Audit row 50: shared settings sync per setting (docs/engineering/SYNC_DESIGN.md §13).
--
-- Settings used to upload as one blob stamped with the upload time, so a phone that hadn't pulled
-- the other phone's change uploaded its older copy over it. Each shared setting is now its own row,
-- with the time it last changed, and the keep-newer rule orders two phones' changes, as for mood
-- entries, check-offs, goals and reminders. The switches that belong to one phone (Sync journal
-- notes, local-only mode and the backup prompt's state) never sync (docs/DECISIONS.md § 19).

create table if not exists public.setting_items (
  user_id uuid not null references auth.users (id) on delete cascade,
  key text not null,
  value_json jsonb not null,
  updated_at_ms bigint not null,
  primary key (user_id, key)
);

alter table public.setting_items enable row level security;

drop policy if exists "setting_items_all_own" on public.setting_items;
create policy "setting_items_all_own"
  on public.setting_items for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop trigger if exists setting_items_keep_newer on public.setting_items;
create trigger setting_items_keep_newer
  before update on public.setting_items
  for each row execute function public.keep_newer_row();

-- Settings already in the cloud become items, at the time their blob was uploaded. The device-only
-- switches stay behind.
insert into public.setting_items (user_id, key, value_json, updated_at_ms)
select s.user_id, kv.key, kv.value, s.updated_at_ms
from public.app_settings s, jsonb_each(s.settings_json) as kv
where jsonb_typeof(s.settings_json) = 'object'
  and kv.key not in ('syncJournalNotes', 'localOnlyMode', 'cloudBackupPromptDismissed')
on conflict (user_id, key) do nothing;
