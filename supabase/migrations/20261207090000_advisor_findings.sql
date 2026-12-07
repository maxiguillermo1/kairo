-- Gate 4, audit row 61: what Supabase's advisors found in Kairo's schema.
--
-- `npm run check:advisors` runs splinter, the lints behind the Security and Performance Advisors in
-- Supabase's dashboard, against every migration. On a fresh database it found these.
--
-- touch_changed_xid() left its search_path to the caller (lint 0011). It calls only
-- pg_catalog.pg_current_xact_id(), so an empty search_path changes nothing it does.
--
-- handle_new_user() runs as its owner, and anon and authenticated could execute it (lints 0028 and
-- 0029). It returns trigger, so Postgres refuses a direct call ("trigger functions can only be
-- called as triggers"). Postgres also checks EXECUTE when a trigger is created, not when it fires:
-- a role without EXECUTE still gets its profile row. Both were measured on Postgres 16. Nobody needs
-- EXECUTE on it, so the advisors' finding goes.
--
-- pg_graphql shows the name and columns of every table anon or authenticated can select at
-- /graphql/v1, and Supabase's default grants let both select every table (lints 0026 and 0027;
-- inferred from the defaults, and the check's plant shows the lints firing on a local Supabase).
-- Kairo never uses GraphQL. Supabase's remediation for that case is to drop the extension.

create or replace function public.touch_changed_xid() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.changed_xid := pg_catalog.pg_current_xact_id();
  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;

drop extension if exists pg_graphql;
