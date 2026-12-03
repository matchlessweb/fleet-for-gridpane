-- Undoes supabase/migrations/20261202000100_sync_runs_live.sql: takes the sync
-- record off the database's live feed. Screens go back to reading it once a
-- minute when no sync is running. No table or row changes. Safe to run more
-- than once.

do $do$ begin
  if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'sync_runs') then
    alter publication "supabase_realtime" drop table public."sync_runs";
  end if;
end $do$;
