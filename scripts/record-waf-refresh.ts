/**
 * Record how a run of the daily WAF refresh ended, for the WAF pages.
 * Run by scripts/waf-refresh.sh at its end; not for running by hand.
 *
 *   node --experimental-strip-types scripts/record-waf-refresh.ts \
 *     --status loaded|failed --run <run folder> [--reason <text>] [--outcome <file>]
 *
 * --outcome is the file the ingest leaves when it loads nothing. When it is there
 * it says whether the run was held or failed, and why; --status and --reason are
 * what the job itself knew. Writes one row to cloudflare_waf_refreshes and removes
 * rows older than KEEP_DAYS. When the refresh starts to load nothing it also puts one
 * entry in the bell. Exit 0 when the row was written, 1 otherwise.
 */
import { createClient } from "@supabase/supabase-js";
import * as dotenv from "dotenv";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { acceptCommand, isNews, newsMessage, REFRESH_LOG_TARGET, safeReason, type HeldZone, type RefreshOutcome, type WafRefresh, type WafRefreshStatus } from "../lib/waf-refresh.ts";

const KEEP_DAYS = 90;

function fail(msg: string): never {
  console.error(`not recorded: ${msg}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const valueOf = (name: string) => {
  const i = args.indexOf(name);
  return i === -1 ? "" : args[i + 1] ?? "";
};

const given = valueOf("--status");
if (given !== "loaded" && given !== "failed") fail("--status must be loaded or failed");
const run = valueOf("--run");
const outcomePath = valueOf("--outcome");

let outcome: RefreshOutcome | null = null;
if (given !== "loaded" && outcomePath && existsSync(outcomePath)) {
  try {
    outcome = JSON.parse(readFileSync(outcomePath, "utf8")) as RefreshOutcome;
  } catch {
    console.error(`${outcomePath} could not be read; recording the job's own reason`);
  }
}

const held: HeldZone[] = outcome?.status === "held" && Array.isArray(outcome.held) ? outcome.held : [];
const status: WafRefreshStatus = given === "loaded" ? "loaded" : held.length > 0 ? "held" : "failed";
const reason = status === "failed" ? safeReason(outcome?.reason || valueOf("--reason") || "no reason was given") : null;

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
dotenv.config({ path: join(repoRoot, ".env.local"), quiet: true });
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) fail(".env.local needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

// Read before this run is added: what the bell has already been told.
const before = given === "loaded" ? null : await db.from("cloudflare_waf_refreshes").select("*").order("finished_at", { ascending: false }).limit(1);
const onScreen = given === "loaded" ? null : await db.from("cloudflare_waf_runs").select("ingested_at").order("generated_at", { ascending: false }).order("id", { ascending: false }).limit(1);

const made = await db
  .from("cloudflare_waf_refreshes")
  .insert({
    status,
    run_dir: run || null,
    reason,
    // Only the fields the pages use.
    held: held.map(({ zone, zone_id, kind, had, account, why }) => ({
      zone, zone_id: zone_id ?? null, kind, had, account: account ?? null,
      why: why ? { code: why.code, at: why.at ?? null, by: why.by ?? null } : null,
    })),
    accept_command: status === "held" && run ? acceptCommand(repoRoot, run) : null,
  })
  .select("id")
  .single();
if (made.error) {
  fail(
    /cloudflare_waf_refreshes/.test(made.error.message) && /(does not exist|schema cache|not find)/i.test(made.error.message)
      ? "the database has no cloudflare_waf_refreshes table yet. Apply supabase/migrations/20261130000000_waf_refreshes.sql (SETUP.md, step 4)."
      : made.error.message
  );
}

// The bell. A problem entry, so it stays open until someone marks it resolved. If
// what came before cannot be read, say it: twice is better than never.
if (status !== "loaded") {
  const rows = (before?.data as WafRefresh[] | null) ?? [];
  const loadedAt = (onScreen?.data as { ingested_at: string }[] | null)?.[0]?.ingested_at ?? null;
  const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  if (isNews({ status, held }, rows, loadedAt)) {
    const told = await db.from("system_logs").insert({ level: "warning", message: newsMessage({ status, held, reason }, when), site_url: REFRESH_LOG_TARGET });
    if (told.error) console.error(`recorded, but not added to the bell: ${told.error.message}`);
  }
}

const cutoff = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString();
const pruned = await db.from("cloudflare_waf_refreshes").delete().lt("finished_at", cutoff);
if (pruned.error) console.error(`recorded, but rows older than ${KEEP_DAYS} days were not removed: ${pruned.error.message}`);
console.log(`recorded for the WAF pages: ${status}`);
