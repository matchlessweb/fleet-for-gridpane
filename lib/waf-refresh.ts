/**
 * How the daily Cloudflare WAF refresh ended (table public.cloudflare_waf_refreshes,
 * migration 20261130000000_waf_refreshes.sql), and what the WAF pages say about it.
 *
 * Imported by the app (as "@/lib/waf-refresh") and by scripts run with
 * node --experimental-strip-types (as "../lib/waf-refresh.ts"), so it uses no path
 * aliases and nothing TypeScript-only at run time.
 */

export type HeldKind = "gone" | "rules_gone";
export type HeldWhy = {
  /**
   * deleted        the audit log has the zone being deleted
   * rules_changed  the audit log has the zone's custom rules being changed
   * none_logged    the audit log was read and has neither
   * account_gone   the token can no longer see the account the zone was in
   * unreadable     the audit log could not be read
   */
  code: "deleted" | "rules_changed" | "none_logged" | "account_gone" | "unreadable";
  at?: string | null;
  by?: "user" | "cloudflare" | null;
};
export type HeldZone = {
  zone: string;
  zone_id?: string | null;
  kind: HeldKind;
  /** The rules the zone had in the run on screen. */
  had: number;
  account?: string | null;
  why?: HeldWhy | null;
};

export type WafRefreshStatus = "loaded" | "held" | "failed";
export type WafRefresh = {
  id: number;
  finished_at: string;
  status: WafRefreshStatus;
  run_dir: string | null;
  reason: string | null;
  held: HeldZone[];
  accept_command: string | null;
};

/** What the ingest leaves for the recorder when it refuses a run. */
export type RefreshOutcome = { status: "held" | "failed"; reason: string; since?: string | null; held?: HeldZone[] };

type ZoneCount = { name: string; nrules: number; zone_id?: string | null; account?: string | null };

/**
 * Which changes an unattended run does not accept on its own, by zone name: a zone
 * that is no longer in the report, and a zone that had rules and now has none. A
 * person running the ingest sees the summary and can judge whether either is real;
 * the daily job cannot, so it loads nothing and leaves it for a person.
 */
export function heldZones(previous: ZoneCount[], next: { name: string; nrules: number }[]): HeldZone[] {
  const now = new Map(next.map((z) => [z.name, z.nrules]));
  const held: HeldZone[] = [];
  for (const z of [...previous].sort((a, b) => a.name.localeCompare(b.name))) {
    const base = { zone: z.name, zone_id: z.zone_id ?? null, had: z.nrules, account: z.account ?? null };
    if (!now.has(z.name)) held.push({ ...base, kind: "gone" });
    else if (z.nrules > 0 && now.get(z.name) === 0) held.push({ ...base, kind: "rules_gone" });
  }
  return held;
}

/** One held zone in the words the daily job's log uses. */
export function heldLine(h: HeldZone): string {
  return h.kind === "gone" ? `${h.zone} is no longer in the report` : `${h.zone} had ${h.had} rules and now has none`;
}

/**
 * A reason that may be stored and shown. One line, not too long, and any long run
 * of letters and digits (what a key looks like) is replaced by its length.
 */
export function safeReason(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  const masked = line.replace(/[A-Za-z0-9_+=-]{24,}/g, (s) =>
    /[0-9]/.test(s) && /[A-Za-z]/.test(s) ? `<${s.length}-char value hidden>` : s
  );
  return masked.length > 400 ? `${masked.slice(0, 399)}…` : masked;
}

/** One argument of a shell command, quoted so the shell takes it as it is. */
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** The line a person runs to load a held run. */
export function acceptCommand(repo: string, run: string): string {
  return `cd ${shellQuote(repo)} && npm run waf:ingest -- ${shellQuote(run)}`;
}

// ── what the pages say ──────────────────────────────────────────────────────

/** A daily job that has not reported for this long has stopped. A day, and a day's grace for a machine that was asleep. */
export const REFRESH_QUIET_AFTER_MS = 48 * 3_600_000;

export type RefreshNotice = {
  kind: "held" | "failed" | "quiet";
  /** The newest run on record. */
  latest: WafRefresh;
  /** When the unbroken string of runs that loaded nothing began. Null for "quiet". */
  since: string | null;
  /** How many runs are in that string. */
  runs: number;
  /** The newest run on record is older than REFRESH_QUIET_AFTER_MS. */
  quiet: boolean;
};

/**
 * What to say beside the inventory's date, or null when there is nothing to say.
 * A run counts only if it ended after the inventory on screen was loaded: loading
 * a held run by hand settles every hold before it.
 */
export function refreshNotice(loadedAt: string | null, rows: WafRefresh[], now: number): RefreshNotice | null {
  if (rows.length === 0) return null;
  const sorted = [...rows].sort((a, b) => Date.parse(b.finished_at) - Date.parse(a.finished_at) || b.id - a.id);
  const latest = sorted[0];
  const quiet = now - Date.parse(latest.finished_at) > REFRESH_QUIET_AFTER_MS;
  const loaded = loadedAt ? Date.parse(loadedAt) : -Infinity;
  const streak: WafRefresh[] = [];
  for (const r of sorted) {
    if (r.status === "loaded" || Date.parse(r.finished_at) <= loaded) break;
    streak.push(r);
  }
  if (streak.length > 0 && latest.status !== "loaded") {
    return { kind: latest.status, latest, since: streak[streak.length - 1].finished_at, runs: streak.length, quiet };
  }
  return quiet ? { kind: "quiet", latest, since: null, runs: 0, quiet } : null;
}

/** What a bell entry about the refresh is filed under; the bell links it to the Cloudflare page. */
export const REFRESH_LOG_TARGET = "Cloudflare refresh";

/**
 * Whether a run just recorded is news for the bell: the first of a string of runs
 * that loaded nothing, one that stopped for another reason than the run before it,
 * or a hold with a zone the one before it did not have. The same hold tomorrow is
 * not: the entry is still there, open, until someone marks it resolved.
 */
export function isNews(made: Pick<WafRefresh, "status" | "held">, before: WafRefresh[], loadedAt: string | null): boolean {
  if (made.status === "loaded") return false;
  const last = [...before].sort((a, b) => Date.parse(b.finished_at) - Date.parse(a.finished_at) || b.id - a.id)[0];
  if (!last || last.status !== made.status) return true;
  if (loadedAt && Date.parse(last.finished_at) <= Date.parse(loadedAt)) return true;
  const known = new Set((last.held ?? []).map((h) => `${h.kind} ${h.zone}`));
  return made.held.some((h) => !known.has(`${h.kind} ${h.zone}`));
}

/** The bell entry. The part in brackets is its title. */
export function newsMessage(made: Pick<WafRefresh, "status" | "held" | "reason">, when: (iso: string) => string): string {
  if (made.status === "failed")
    return `[Cloudflare refresh failing] The daily refresh loaded nothing: ${made.reason ?? "no reason was recorded."}`;
  const n = made.held.length;
  const lines = made.held.slice(0, 20).map((h) => `${h.zone}: ${heldChange(h)} ${heldReason(h, when)}`);
  if (n > lines.length) lines.push(`and ${n - lines.length} more`);
  return [
    `[Cloudflare refresh on hold] ${n === 1 ? "One zone" : `${n} zones`} changed in a way the daily job does not accept without a person, so it loaded nothing.`,
    ...lines,
    "The Cloudflare page has the command that loads it.",
  ].join("\n");
}

/** What changed, for a person: "No longer in Cloudflare", "Had 5 rules, now has none". */
export function heldChange(h: HeldZone): string {
  if (h.kind === "rules_gone") return `Had ${h.had} ${h.had === 1 ? "rule" : "rules"}, now has none.`;
  return h.had > 0
    ? `No longer in Cloudflare’s list. It had ${h.had} ${h.had === 1 ? "rule" : "rules"}.`
    : "No longer in Cloudflare’s list. It had no rules.";
}

/** Why, from the audit log. `when` turns a time into words. */
export function heldReason(h: HeldZone, when: (iso: string) => string): string {
  const w = h.why;
  const at = w?.at ? ` on ${when(w.at)}` : "";
  const account = h.account ? ` (${h.account})` : "";
  switch (w?.code) {
    case "deleted":
      return w.by === "cloudflare"
        ? `Cloudflare removed it from the account${at}. That usually follows a move to another account or a nameserver change.`
        : w.by === "user"
          ? `Someone with access to the account deleted it${at}.`
          : `It was deleted from the account${at}.`;
    case "rules_changed":
      return w.by === "user"
        ? `Someone with access to the account changed its custom rules${at}.`
        : `Its custom rules were changed${at}.`;
    case "none_logged":
      return h.kind === "gone"
        ? "Cloudflare’s audit log has no deletion. The token may have lost access to the zone: check before accepting."
        : "Cloudflare’s audit log has no rule change. Check the zone’s rules in Cloudflare before accepting.";
    case "account_gone":
      return `The token can no longer see the account the zone was in${account}.`;
    case "unreadable":
      return "Cloudflare’s audit log could not be read, so the reason is not known. Check in Cloudflare.";
    default:
      return "The reason was not recorded. Check in Cloudflare.";
  }
}

/** True when the audit log explains every held zone. */
export function allExplained(held: HeldZone[]): boolean {
  return held.length > 0 && held.every((h) => h.why?.code === "deleted" || h.why?.code === "rules_changed");
}
