-- Undoes supabase/migrations/20261202000000_site_vulns_backups.sql: drops the two
-- columns. Run it only after the app that reads them is no longer deployed, or
-- the sync's site writes will fail on the missing columns.
-- Nothing is lost that the next sync could not read again from GridPane.
-- Safe to run more than once.

alter table public.sites drop column if exists wp_vulns_found;
alter table public.sites drop column if exists backup_destinations;
