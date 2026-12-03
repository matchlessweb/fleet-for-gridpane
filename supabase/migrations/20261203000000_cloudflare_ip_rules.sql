-- Each zone's Cloudflare IP Access Rules, so Fleet can say whether a block it
-- recorded (ip_blocks, layer 'cloudflare') is really in place, rather than calling
-- every Cloudflare block "recorded only".
--
--   ip_rules          [{"ip": "203.0.113.7", "mode": "block", "kind": "permanent", "scope": "zone"}]:
--                     single addresses and ranges only. kind says who made the rule,
--                     from the start of its note: "permanent" (Fleet's permanent block),
--                     "fail2ban" (a ban the Fail2Ban action holds) or "other". The
--                     note itself is never stored. Null when the rules could not be
--                     read, or on rows from before this file.
--   ip_rules_read_at  when they were read.
--
-- Written by the service only: scripts/ingest-waf-report.ts, from the ip-rules.json
-- that scripts/waf-inventory.py writes beside report.json in each run of the daily
-- refresh. A browser reads them (the table's existing read rule) and cannot change them.
-- Kept out of the WAF report itself, so a ban coming or going never makes a new WAF run.
--
-- Adds columns only; nothing is read or rewritten. Safe to run more than once.
-- To undo: supabase/rollbacks/20261203000000_cloudflare_ip_rules.sql

alter table public.cloudflare_zones add column if not exists ip_rules jsonb;
alter table public.cloudflare_zones add column if not exists ip_rules_read_at timestamptz;

do $do$ begin
  if not exists (select 1 from pg_constraint where conname = 'cloudflare_zones_ip_rules_array' and conrelid = 'public.cloudflare_zones'::regclass) then
    alter table public.cloudflare_zones add constraint cloudflare_zones_ip_rules_array
      check (ip_rules is null or jsonb_typeof(ip_rules) = 'array');
  end if;
end $do$;

comment on column public.cloudflare_zones.ip_rules is
  'The zone''s IP Access Rules on addresses and ranges: [{ip, mode, kind, scope}], kind permanent|fail2ban|other. Never the note. Null = not read.';
comment on column public.cloudflare_zones.ip_rules_read_at is
  'When ip_rules was read from Cloudflare.';

notify pgrst, 'reload schema';
