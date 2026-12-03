-- Adds the sync record (public.sync_runs) to the database's live feed, so every
-- open screen hears the moment a sync starts, moves or ends, wherever it was
-- started: the app, another tab, or npm run sync on someone's machine. Before
-- this, a screen with no sync running read the record once a minute, so a sync
-- started from the command line took up to a minute to show.
--
-- The app keeps reading once a minute as well, so a screen still shows a sync
-- if the live feed drops, or if this file has not been run.
--
-- The feed carries only what the reader may already read: a signed-in account
-- with a strong session (the access rules on sync_runs apply to it too).
--
-- Changes no table and no row. Safe to run more than once: it adds the table to
-- the feed only when the feed exists and does not have it yet.
-- To undo: supabase/rollbacks/20261202000100_sync_runs_live.sql

do $do$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'sync_runs') then
    alter publication "supabase_realtime" add table public."sync_runs";
  end if;
end $do$;
