-- How each run of the daily Cloudflare WAF refresh ended, so the WAF pages can say
-- why the inventory on screen is not newer. Before this, a run that was held back
-- or failed wrote nothing to the database, and the only sign was a date getting older.
--
-- One row per run, written only by the service (scripts/record-waf-refresh.ts, at
-- the end of scripts/waf-refresh.sh). A browser reads it and cannot change it.
--
--   status   loaded  the report was loaded, or matched the one already loaded
--            held    a zone is gone, or lost every rule; nothing was loaded
--            failed  the inventory or the ingest could not finish
--   held     for a held run: one object per zone (zone, kind, had, account, why).
--            "why" comes from Cloudflare's audit log: what happened, when, and
--            whether a user or Cloudflare did it. Never an email or IP address.
--   reason   for a failed run: what stopped it, in words
--   accept_command  for a held run: the line a person runs to load it
--
-- Adds a table only; nothing else is read or rewritten. Safe to run more than once.
-- To undo: supabase/rollbacks/20261130000000_waf_refreshes.sql

create table if not exists public.cloudflare_waf_refreshes (
  id             bigint generated always as identity primary key,
  finished_at    timestamptz not null default now(),
  status         text not null check (status in ('loaded', 'held', 'failed')),
  run_dir        text,
  reason         text,
  held           jsonb not null default '[]'::jsonb check (jsonb_typeof(held) = 'array'),
  accept_command text
);

comment on table public.cloudflare_waf_refreshes is
  'One row per run of the daily Cloudflare WAF refresh: how it ended and why. Written by the service only.';

create index if not exists cloudflare_waf_refreshes_finished_at on public.cloudflare_waf_refreshes (finished_at desc);

-- The same access as every other table: the strong-session rule, then read-only
-- for a signed-in account.
alter table public.cloudflare_waf_refreshes enable row level security;
drop policy if exists "strong session only" on public.cloudflare_waf_refreshes;
create policy "strong session only" on public.cloudflare_waf_refreshes as restrictive for all to anon, authenticated
  using ((select public.session_is_strong())) with check ((select public.session_is_strong()));
drop policy if exists "cloudflare_waf_refreshes authenticated read" on public.cloudflare_waf_refreshes;
create policy "cloudflare_waf_refreshes authenticated read" on public.cloudflare_waf_refreshes for select to authenticated using (true);

revoke all on table public.cloudflare_waf_refreshes from anon, authenticated;
grant select on table public.cloudflare_waf_refreshes to authenticated;

notify pgrst, 'reload schema';
