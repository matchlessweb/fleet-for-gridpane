-- Undoes supabase/migrations/20261130000000_waf_refreshes.sql: drops the record of
-- how each daily WAF refresh ended. The WAF pages then say that record could not be
-- read, and the daily job says it could not write it; the inventory itself, and the
-- loading of it, are untouched. Safe to run more than once.

drop table if exists public.cloudflare_waf_refreshes;

notify pgrst, 'reload schema';
