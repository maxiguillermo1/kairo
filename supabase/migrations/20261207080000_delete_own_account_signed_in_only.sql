-- Gate 4, audit row 55: only a signed-in user can call delete_own_account().
--
-- The function runs as its owner, and row-level security doesn't apply to functions. Supabase grants
-- EXECUTE on every new function in public to anon and authenticated directly
-- (https://supabase.com/docs/guides/api/securing-your-api), so the revoke from PUBLIC in
-- 20260520100000 left signed-out clients able to call it, and only its own auth.uid() check refused
-- them. remove_journal_notes() and sync_watermark() already revoke from anon. `npm run check:rls`
-- fails when any function in public can be called signed out.

revoke execute on function public.delete_own_account() from anon;
