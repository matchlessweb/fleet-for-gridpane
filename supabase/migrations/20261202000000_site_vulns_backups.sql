-- Two columns for the site pages, both read from GridPane by the sync.
--
--   wp_vulns_found       GridPane's own flag that its WordPress vulnerability scan
--                        found something on the site. GridPane's app shows it as
--                        "WordPress vulnerabilities found" and lists them under
--                        Security, Vulnerability Scanning; its API gives only the
--                        flag. From the site list, so every sync fills it.
--   backup_destinations  The remote backup destinations attached to the site
--                        (Backblaze, Wasabi, ...) and the state GridPane reports
--                        for each attachment, as [{"name": ..., "status": ...}].
--                        From each site's own record (vpsServices). It says where
--                        remote backups go, not whether a backup ran: GridPane's
--                        API has no record of backup runs.
-- Both are null until the first sync after this file runs.
--
-- Adds columns only; nothing is read or rewritten. Safe to run more than once.
-- To undo: supabase/rollbacks/20261202000000_site_vulns_backups.sql

alter table public.sites add column if not exists wp_vulns_found boolean;
alter table public.sites add column if not exists backup_destinations jsonb;
