/**
 * The tabs on a server's page and on a site's page: which there are, how the
 * address names one, and what each report says about itself on the row (a dot)
 * and in Overview's status strip.
 *
 * Everything here is worked out from the rules the reports already have
 * (lib/fail2ban.ts, lib/waf-status.ts, lib/opcache-status.ts, lib/cloudflare-waf.ts):
 * a tab hides its panel, so a panel's warning has to show on the tab, and it must
 * be the same warning. scripts/test-detail-tabs.ts runs this file under Node, so
 * imports carry their extension.
 */
import {
  ageText,
  gridpaneJails,
  serverSummary as f2bSummary,
  siteStatus as f2bSiteStatus,
  plural,
  type ServerF2bRow,
  type SiteF2bRow,
  type ZoneRef,
} from "./fail2ban.ts";
import {
  dayCount,
  eightGMeta,
  needsAttention,
  posture,
  reportStale,
  rulesetsSwitchedOff,
  sevenGMeta,
  sevenGOn,
  summaryText as wafText,
  wafSummary,
  type ServerWafRow,
  type SiteWafRow,
} from "./waf-status.ts";
import {
  reportStale as cacheStale,
  serverSummary as cacheSummary,
  siteCache,
  versionMeta,
  type PhpOpcacheRow,
  type ServerOpcacheRow,
} from "./opcache-status.ts";
import { KLASS_META, normalizeHost, reachMeta, staleness, type WafKlass, type WafReach } from "./cloudflare-waf.ts";
import { refreshNotice, type WafRefresh } from "./waf-refresh.ts";

// ── the tabs ────────────────────────────────────────────────────────────────

export type ServerView = "overview" | "fail2ban" | "waf" | "cache";
export type SiteView = "overview" | "php" | "cloudflare" | "fail2ban" | "waf";

export type DetailTab<K extends string> = {
  key: K;
  label: string;
  /** Below `sm`, where the whole row has to fit a phone. */
  short?: string;
};

export const SERVER_TABS: readonly DetailTab<ServerView>[] = [
  { key: "overview", label: "Overview" },
  { key: "fail2ban", label: "Fail2Ban" },
  { key: "waf", label: "7G and 8G", short: "7G · 8G" },
  { key: "cache", label: "PHP code cache", short: "Code cache" },
];

export const SITE_TABS: readonly DetailTab<SiteView>[] = [
  { key: "overview", label: "Overview" },
  { key: "php", label: "PHP" },
  { key: "cloudflare", label: "Cloudflare WAF", short: "Cloudflare" },
  { key: "fail2ban", label: "Fail2Ban" },
  { key: "waf", label: "7G and 8G", short: "7G · 8G" },
];

/** The query parameter that names the open tab. */
export const VIEW_PARAM = "view";

/** The tab an address asks for. Nothing, or a name this page does not have, is the first tab. */
export function readView<K extends string>(tabs: readonly DetailTab<K>[], value: string | null | undefined): K {
  return tabs.find((t) => t.key === value)?.key ?? tabs[0].key;
}

/** The address of one tab. The first tab is the page's plain address. */
export function viewHref<K extends string>(tabs: readonly DetailTab<K>[], path: string, view: K): string {
  return view === tabs[0].key ? path : `${path}?${VIEW_PARAM}=${view}`;
}

export const serverHref = (id: number, view: ServerView = "overview") => viewHref(SERVER_TABS, `/servers/${id}`, view);
/** A staging copy's id is its live site's made negative (lib/site-row-id.ts); it works here as it is. */
export const siteHref = (id: number, view: SiteView = "overview") => viewHref(SITE_TABS, `/sites/${id}`, view);

// ── what a report says about itself ─────────────────────────────────────────

/** A dot on a tab. `words` is the whole reason, for a screen reader. */
export type TabFlag = { tone: "warn" | "danger"; words: string };

/** One cell of the status strip, and its tab's dot. */
export type ReportLine = { headline: string; note: string; flag: TabFlag | null };

/** `null` while the report is still loading: no dot, and the cell holds its place. */
export type Report = ReportLine | null;

export type F2bLoaded =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; server: ServerF2bRow | null; sites: SiteF2bRow[]; zones: ZoneRef[] };

export type WafLoaded =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; servers: ServerWafRow[]; sites: SiteWafRow[] };

export type OpcLoaded =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; servers: ServerOpcacheRow[]; versions: PhpOpcacheRow[] };

/** The Cloudflare zone for one site, as the zone section loads it. */
export type ZoneLoaded<Z> =
  | { status: "loading" }
  | { status: "error"; message: string }
  /** No inventory run has been loaded into the app yet. */
  | { status: "no-run" }
  | { status: "ready"; zone: Z | null; run: { generated_at: string; ingested_at: string }; refreshes: WafRefresh[] };

const look = (tone: "warn" | "danger", headline: string, note: string): ReportLine => ({
  headline,
  note,
  flag: { tone, words: `${headline}. ${note}` },
});
const unread = (): ReportLine => look("warn", "Could not be read", "The tab shows the error.");
const noServer = (): ReportLine => ({ headline: "No server", note: "This site is not attached to one.", flag: null });
const neverReported = (): ReportLine => look("warn", "Not reported", "The agent has sent no report.");
const overdue = (reportedAt: string, now: Date): ReportLine => look("warn", "Not reported", `Last report ${ageText(reportedAt, now)}.`);
/** "Broken" beats "worth a look". */
const worse = (danger: boolean): "warn" | "danger" => (danger ? "danger" : "warn");
const needLook = (n: number) => `${n} ${n === 1 ? "needs" : "need"} a look`;

/* ── a server ── */

export function serverFail2BanReport(data: F2bLoaded, now: Date): Report {
  if (data.status === "loading") return null;
  if (data.status === "error") return unread();
  const { server, sites, zones } = data;
  if (!server) return neverReported();
  const s = f2bSummary(sites, server, zones, now);
  if (s.stale) return overdue(server.reported_at, now);
  const headline = `${s.working} of ${plural(s.total, "site", "sites")} working`;
  if (!server.fail2ban_running) return look("danger", "Not running", server.fail2ban_present ? "Installed, but not answering." : "Fail2Ban is not installed.");
  if (!server.token_file_present) return look("danger", headline, "The Cloudflare token file is missing.");
  const broken = s.counts.broken;
  const waiting = s.counts["plugin-off"] + s.counts["not-reported"];
  if (broken + waiting > 0) return look(worse(broken > 0), headline, `${needLook(broken + waiting)}.`);
  if (gridpaneJails(server).some((j) => j.actions.includes("gpcloudflare")))
    return look("warn", headline, "A jail uses the old account key.");
  return { headline, note: `${plural(s.activeBlocks, "address", "addresses")} blocked now.`, flag: null };
}

export function serverWafReport(data: WafLoaded, now: Date): Report {
  if (data.status === "loading") return null;
  if (data.status === "error") return unread();
  const server = data.servers[0] ?? null;
  if (!server) return neverReported();
  if (reportStale(server.reported_at, now)) return overdue(server.reported_at, now);
  if (data.sites.length === 0) return { headline: "No sites", note: "The report lists none.", flag: null };
  const s = wafSummary(data.sites);
  const headline = `${s.sevenOn} of ${plural(s.sites, "site", "sites")} on 7G`;
  const attention = data.sites.filter(wafNeedsLook);
  if (attention.length > 0) return look(worse(attention.some(wafDanger)), headline, `${needLook(attention.length)}.`);
  // The rest of summaryText, after the figure the headline already gives.
  const rest = wafText(s).replace(/\.$/, "").split(", ").slice(1).join(", ");
  return { headline, note: rest ? `${rest}.` : "Nothing needs a look.", flag: null };
}

export function serverCacheReport(data: OpcLoaded, now: Date): Report {
  if (data.status === "loading") return null;
  if (data.status === "error") return unread();
  const server = data.servers[0] ?? null;
  if (!server) return neverReported();
  if (cacheStale(server.reported_at, now)) return overdue(server.reported_at, now);
  const s = cacheSummary(data.versions, now);
  const headline = `${plural(s.inUse, "PHP version", "PHP versions")} in use`;
  if (s.danger + s.warn > 0) return look(worse(s.danger > 0), headline, s.text);
  return { headline, note: s.versions === 0 ? s.text : "Every code cache has room.", flag: null };
}

/* ── a site ── */

export function siteFail2BanReport(data: F2bLoaded, serverId: number | undefined, host: string, now: Date): Report {
  if (!serverId) return noServer();
  if (data.status === "loading") return null;
  if (data.status === "error") return unread();
  const status = f2bSiteStatus(fail2BanRow(data.sites, host), data.server, data.zones, now);
  const note = F2B_NOTE[status.key];
  return status.tone === "warn" || status.tone === "danger"
    ? { headline: status.label, note, flag: { tone: status.tone, words: `${status.label}. ${status.reason}` } }
    : { headline: status.label, note, flag: null };
}

/** One short line each: the whole reason is on the tab, and in the dot's words. */
const F2B_NOTE = {
  working: "Bans reach Cloudflare and the server.",
  "plugin-off": "The WordPress plugin is off.",
  "local-only": "No Cloudflare zone is mapped.",
  broken: "The tab shows what failed.",
  "not-reported": "No recent report.",
} as const;

export function siteWafReport(data: WafLoaded, serverId: number | undefined, host: string, now: Date): Report {
  if (!serverId) return noServer();
  if (data.status === "loading") return null;
  if (data.status === "error") return unread();
  const server = data.servers[0] ?? null;
  if (!server) return neverReported();
  const row = wafRow(data.sites, host);
  if (!row) return look("warn", "Not in the report", "The report does not list this site.");
  if (reportStale(server.reported_at, now)) return overdue(server.reported_at, now);
  const eight = eightGMeta(row);
  const off = rulesetsSwitchedOff(row).length;
  const note =
    eight.tone === "warn" || eight.tone === "danger"
      ? `8G: ${eight.label.toLowerCase()}.`
      : off > 0
        ? `${plural(off, "ruleset", "rulesets")} switched off.`
        : posture(row).key === "8g-only"
          ? "7G is off."
        : eight.mode === "none"
          ? "8G is not installed."
          : // Observing or blocking: the headline says which, so the figure goes here.
            eightDay(row);
  const seven = sevenGMeta(row);
  // GridPane set to another firewall: posture() only knows 7G and 8G.
  const other = seven.tone === "warn" && !sevenGOn(row);
  const headline = other ? `${seven.label}, not 7G` : posture(row).label;
  return wafNeedsLook(row) ? look(worse(wafDanger(row)), headline, note) : { headline, note, flag: null };
}

/** One line of the strip. lib/waf-status.ts's eightDayText is the same figure in a full sentence, on the tab. */
function eightDay(row: SiteWafRow): string {
  if (!row.g8_day) return "8G has no log yet.";
  return `8G ${row.g8_mode === "enforce" ? "matched" : "would block"} ${row.g8_day.total === 0 ? "nothing" : dayCount(row.g8_day)} in 24 hours.`;
}

export function siteCacheReport(data: OpcLoaded, serverId: number | undefined, host: string, now: Date): Report {
  if (!serverId) return noServer();
  if (data.status === "loading") return null;
  if (data.status === "error") return unread();
  const server = data.servers[0] ?? null;
  if (!server) return neverReported();
  if (cacheStale(server.reported_at, now)) return overdue(server.reported_at, now);
  const cache = siteCache(data.versions, host);
  if (!cache) return { headline: "Not in the report", note: "No PHP pool is listed for this site.", flag: null };
  const meta = versionMeta(cache.row, now);
  const note = `PHP ${cache.row.php_version}${cache.others.length ? `, shared with ${plural(cache.others.length, "other site", "other sites")}` : ""}.`;
  return meta.tone === "warn" || meta.tone === "danger" ? look(meta.tone, meta.label, note) : { headline: meta.label, note, flag: null };
}

/**
 * The site's Cloudflare zone. A "Variant" or "Own rules" zone gets no dot, nor
 * does a front door the inventory could not name: those are usually deliberate,
 * so the dot would always be lit and stop meaning anything. The strip and the
 * pills still say them.
 */
export function siteZoneReport(
  data: ZoneLoaded<{ klass: WafKlass; reach: WafReach | null; paused?: boolean | null }>,
  host: string,
  now: Date
): Report {
  if (data.status === "loading") return null;
  if (data.status === "error") return unread();
  if (data.status === "no-run") return look("warn", "No inventory", "None has been loaded yet.");
  const zone = data.zone;
  const klass = zone ? KLASS_META[zone.klass] : null;
  if (zone && klass) {
    const name = normalizeHost(host);
    if (zone.paused) return look("danger", "Paused at Cloudflare", "None of the zone's rules apply.");
    if ((zone.reach?.grey ?? []).some((g) => normalizeHost(g.name) === name)) return look("danger", "DNS-only", "The zone's rules do not apply here.");
    const reach = reachMeta(zone.reach);
    if (reach.tone === "danger") return look("danger", reach.label, "The front door skips its rules.");
    if (klass.tone === "danger") return look("danger", klass.label, "The zone has none at all.");
  }
  const headline = klass?.label ?? "No zone";
  // The inventory is only as good as it is recent, and the panel's stamp says so.
  const age = staleness(data.run.generated_at, now);
  const notice = refreshNotice(data.run.ingested_at, data.refreshes, now.getTime());
  const note = notice ? REFRESH_NOTE[notice.kind] : `The inventory is ${age.age}.`;
  if (age.tone === "danger" || age.tone === "warn") return look(age.tone, headline, note);
  if (notice) return look("warn", headline, note);
  return { headline, note: zone ? KLASS_NOTE[zone.klass] : "No Cloudflare zone covers this site.", flag: null };
}

const REFRESH_NOTE = {
  held: "The daily refresh is on hold.",
  failed: "The daily refresh is failing.",
  quiet: "The daily refresh has not run.",
} as const;

const KLASS_NOTE: Record<WafKlass, string> = {
  standard: "Matches its profile.",
  "standard-reordered": "Same rules, in another order.",
  variant: "Differs from its profile.",
  custom: "Compared with no profile.",
  none: "The zone has none at all.",
};

// ── shared with the panels, so the dot and the panel read the same row ──────

/** Fail2Ban's report names a site by its folder, which has no www. */
export function fail2BanRow(rows: readonly SiteF2bRow[], host: string): SiteF2bRow | null {
  const name = host.trim().toLowerCase().replace(/^www\./, "");
  return rows.find((r) => r.site.toLowerCase() === name) ?? null;
}

export function wafRow(rows: readonly SiteWafRow[], host: string): SiteWafRow | null {
  const name = host.trim().toLowerCase();
  return rows.find((r) => r.site.toLowerCase() === name) ?? null;
}

/** Never quieter than the panel: its pills are sevenGMeta and eightGMeta, its list puts needsAttention first. */
function wafNeedsLook(row: SiteWafRow): boolean {
  const seven = sevenGMeta(row).tone;
  return needsAttention(row) || seven === "warn" || seven === "danger";
}

function wafDanger(row: SiteWafRow): boolean {
  return sevenGMeta(row).tone === "danger" || eightGMeta(row).tone === "danger";
}
