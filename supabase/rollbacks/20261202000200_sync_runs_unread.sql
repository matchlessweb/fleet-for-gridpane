-- Undoes supabase/migrations/20261202000200_sync_runs_unread.sql: drops the two
-- columns. Run it only after the app that writes them is no longer deployed, or
-- the syncs' record writes will fail on the missing columns. What is lost is the
-- list of sites past syncs could not read; the next sync finds them again.
-- Safe to run more than once.

alter table public.sync_runs drop constraint if exists sync_runs_scope_check;
alter table public.sync_runs drop column if exists unread;
alter table public.sync_runs drop column if exists scope;
