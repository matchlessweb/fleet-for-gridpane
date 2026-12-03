-- Undoes supabase/migrations/20261203000000_cloudflare_ip_rules.sql: drops the two
-- columns. The daily refresh's ingest then says it could not store the IP rules and
-- carries on, and the app goes back to calling Cloudflare blocks "recorded only".
-- What is lost is the last read of each zone's rules; the next refresh reads them
-- again once the columns are back. Safe to run more than once.

alter table public.cloudflare_zones drop constraint if exists cloudflare_zones_ip_rules_array;
alter table public.cloudflare_zones drop column if exists ip_rules_read_at;
alter table public.cloudflare_zones drop column if exists ip_rules;

notify pgrst, 'reload schema';
