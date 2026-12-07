-- Audit row 45: goals and goal progress keep the newer of two phones' changes.
--
-- Push uploads every goal a phone holds, each with the time it last changed, so the phone that
-- synced last used to overwrite a later edit made on the other phone. The keep-newer rule from rows
-- 43 and 44 now covers both goal tables. A deleted goal or progress day stays as a tombstone
-- (`deleted_at` set, `updated_at_ms` the time of the delete), so a phone with an older copy can't
-- upload it back, and a later change on another phone still brings it back.

alter table public.goal_progress add column if not exists deleted_at timestamptz;

drop trigger if exists goals_keep_newer on public.goals;
create trigger goals_keep_newer
  before update on public.goals
  for each row execute function public.keep_newer_row();

drop trigger if exists goal_progress_keep_newer on public.goal_progress;
create trigger goal_progress_keep_newer
  before update on public.goal_progress
  for each row execute function public.keep_newer_row();
