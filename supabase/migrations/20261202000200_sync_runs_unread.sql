-- Two columns on the sync record, so a sync that could not read every site says
-- which ones, and those can be read again on their own instead of in a whole new
-- sync (about 11 seconds a site, against about ten minutes for fifty).
--
--   unread  the sites the sync could not read, as [{"id": 123, "url": "example.com"}]:
--           GridPane refused them (429), did not answer, or answered with an error.
--           Empty when every site was read; null on records from before this file.
--   scope   'all' for a whole sync; 'unread' for one that read only the sites an
--           earlier sync could not.
--
-- Written by the service, like the rest of the record; a browser reads it and
-- cannot change it (the access rules on sync_runs already say so).
--
-- Adds columns only; nothing is read or rewritten. Safe to run more than once.
-- To undo: supabase/rollbacks/20261202000200_sync_runs_unread.sql

alter table public.sync_runs add column if not exists unread jsonb;
alter table public.sync_runs add column if not exists scope text not null default 'all';

do $do$ begin
  if not exists (select 1 from pg_constraint where conname = 'sync_runs_scope_check' and conrelid = 'public.sync_runs'::regclass) then
    alter table public.sync_runs add constraint sync_runs_scope_check check (scope in ('all', 'unread'));
  end if;
end $do$;
