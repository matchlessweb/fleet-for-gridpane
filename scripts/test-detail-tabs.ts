/**
 * Checks for lib/detail-tabs.ts.   npm run detailtabs:test
 *
 *   (no option)  the tabs, their addresses, and what each report puts on its tab
 *   --controls   break a copy of the helper one way at a time; each break must be caught
 *
 * DETAIL_TABS_LIB points the checks at another copy (the controls use it: a copy of lib/ and
 * fleet.config.ts, because the helper reads the reports' own rules).
 * What this guards: a warning hidden behind a tab with no dot, a dot that is always lit, a dot
 * whose words differ from the strip's, and a tab address that opens the wrong tab.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const LIB = process.env.DETAIL_TABS_LIB || join(ROOT, "lib/detail-tabs.ts");

const swap = (from: string, to: string) => (s: string) => {
  if (!s.includes(from)) throw new Error(`a control found nothing to change: ${from.slice(0, 60)}`);
  return s.replace(from, to);
};
/** Inside one function, where the same line appears in several. */
const inside = (fn: string, from: string, to: string) => (s: string) => {
  const at = s.indexOf(`function ${fn}(`);
  const hit = at < 0 ? -1 : s.indexOf(from, at);
  const end = at < 0 ? -1 : s.indexOf("\n}", at);
  if (hit < 0 || hit > end) throw new Error(`a control found nothing to change in ${fn}: ${from.slice(0, 60)}`);
  return s.slice(0, hit) + to + s.slice(hit + from.length);
};
const BREAKS: [string, (s: string) => string][] = [
  ["an unknown tab name opens nothing", swap("?? tabs[0].key;", "?? (value as K);")],
  ["the first tab's address carries ?view=", swap("return view === tabs[0].key ? path :", "return false ? path :")],
  ["a site's link drops the tab", swap("viewHref(SITE_TABS, `/sites/${id}`, view)", 'viewHref(SITE_TABS, `/sites/${id}`, "overview")')],
  ["a failed read says nothing", swap('const unread = (): ReportLine => look("warn", "Could not be read", "The tab shows the error.");', 'const unread = (): ReportLine => ({ headline: "Could not be read", note: "The tab shows the error.", flag: null });')],
  ["a server that never reported says nothing", swap('const neverReported = (): ReportLine => look("warn", "Not reported", "The agent has sent no report.");', 'const neverReported = (): ReportLine => ({ headline: "Not reported", note: "", flag: null });')],
  ["broken is amber, not red", swap('(danger ? "danger" : "warn");', '("warn" as const);')],
  ["the dot's words leave out the note", swap("flag: { tone, words: `${headline}. ${note}` },", "flag: { tone, words: `${headline}.` },")],
  ["loading Fail2Ban shows a dot", inside("serverFail2BanReport", 'if (data.status === "loading") return null;', 'if (data.status === "loading") return neverReported();')],
  ["an old Fail2Ban report is trusted", inside("serverFail2BanReport", "if (s.stale) return", "if (false) return")],
  ["Fail2Ban not running is missed", inside("serverFail2BanReport", "if (!server.fail2ban_running) return", "if (false) return")],
  ["a missing token file is missed", inside("serverFail2BanReport", "if (!server.token_file_present) return", "if (false) return")],
  ["a site with its plugin off is not counted", swap('const waiting = s.counts["plugin-off"] + s.counts["not-reported"];', 'const waiting = s.counts["not-reported"];')],
  ["a local-only site lights the server's dot", swap('const waiting = s.counts["plugin-off"]', 'const waiting = s.counts["local-only"] + s.counts["plugin-off"]')],
  ["an old 7G report is trusted on the server", inside("serverWafReport", "if (reportStale(server.reported_at, now)) return", "if (false) return")],
  ["a site needing a look does not reach the server's 7G tab", inside("serverWafReport", "if (attention.length > 0) return", "if (false) return")],
  ["an old cache report is trusted on the server", inside("serverCacheReport", "if (cacheStale(server.reported_at, now)) return", "if (false) return")],
  ["a full code cache does not reach the server's tab", inside("serverCacheReport", "if (s.danger + s.warn > 0) return", "if (false) return")],
  ["a broken site shows no dot", inside("siteFail2BanReport", 'status.tone === "warn" || status.tone === "danger"', 'status.tone === "warn"')],
  ["the site's Fail2Ban row is looked up with its www", swap('.replace(/^www\\./, "");', ";")],
  ["a site missing from the 7G report shows no dot", inside("siteWafReport", "if (!row) return look(", "if (!row) return null; look(")],
  ["an old 7G report is trusted on a site", inside("siteWafReport", "if (reportStale(server.reported_at, now)) return", "if (false) return")],
  ["a switched-off ruleset shows no dot", inside("siteWafReport", "return wafNeedsLook(row) ?", "return wafDanger(row) ?")],
  ["8G blocking is reported as would block", swap('row.g8_mode === "enforce" ? "matched" : "would block"', '"would block"')],
  ["a partly read 8G log is given as an exact count", swap("dayCount(row.g8_day)}", "row.g8_day.total}")],
  ["a full code cache shows no dot on a site", inside("siteCacheReport", 'meta.tone === "warn" || meta.tone === "danger"', 'meta.tone === "warn"')],
  ["a paused zone shows no dot", swap('if (zone.paused) return look("danger", "Paused at Cloudflare", "None of the zone\'s rules apply.");', "")],
  ["a bypassed zone shows no dot", swap('if (reach.tone === "danger") return', "if (false) return")],
  ["a zone with no rules shows no dot", swap('if (klass.tone === "danger") return', "if (false) return")],
  ["a Variant zone lights the dot", swap('if (klass.tone === "danger") return', 'if (klass.tone !== "ok") return')],
  ["a DNS-only host shows no dot", swap("if ((zone.reach?.grey ?? []).some(", "if ([].some(")],
  ["a DNS-only host is compared as typed", swap("const name = normalizeHost(host);", "const name = host;")],
  ["an old inventory shows no dot", swap('if (age.tone === "danger" || age.tone === "warn") return', "if (false) return")],
  ["a held refresh shows no dot", swap("if (notice) return", "if (false) return")],
  ["the 7G pill's own tone is left out of the dot", swap('return needsAttention(row) || seven === "warn" || seven === "danger";', "return needsAttention(row);")],
  ["both blocking is left out of the dot", swap('return needsAttention(row) || seven === "warn"', 'return seven === "warn"')],
  ["another firewall is called no firewall", swap("const headline = other ?", "const headline = false ?")],
  ["another firewall is red", swap('return sevenGMeta(row).tone === "danger" ||', 'return posture(row).tone === "danger" ||')],
  ["the old account key shows no dot", swap('.includes("gpcloudflare"))', '.includes("nothing"))')],
  ["no inventory says nothing", swap('if (data.status === "no-run") return look(', 'if (data.status === "no-run") return null; look(')],
];

if (process.argv.includes("--controls")) {
  const dir = mkdtempSync(join(tmpdir(), "detail-tabs-controls-"));
  let caught = 0;
  try {
    cpSync(join(ROOT, "lib"), join(dir, "lib"), { recursive: true });
    cpSync(join(ROOT, "fleet.config.ts"), join(dir, "fleet.config.ts"));
    writeFileSync(join(dir, "package.json"), '{"type":"module"}');
    const copy = join(dir, "lib/detail-tabs.ts");
    for (const [name, edit] of BREAKS) {
      writeFileSync(copy, edit(readFileSync(LIB, "utf8")));
      const r = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", fileURLToPath(import.meta.url)], { env: { ...process.env, DETAIL_TABS_LIB: copy }, encoding: "utf8" });
      const m = /(\d+) checks, (\d+) failed/.exec(r.stdout || "");
      // A run that fell over is not a catch, and neither is one that failed everything.
      const ok = !!m && Number(m[2]) > 0 && Number(m[2]) < Number(m[1]);
      if (ok) caught++;
      console.log(`  ${ok ? "caught" : "MISSED"}  ${name}  (${m ? `${m[2]} of ${m[1]} failing` : "the run did not finish: " + (r.stderr || "").trim().split("\n").pop()})`);
    }
    // The unbroken copy passes, so it is the break that fails, not the copying.
    writeFileSync(copy, readFileSync(LIB, "utf8"));
    const clean = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", fileURLToPath(import.meta.url)], { env: { ...process.env, DETAIL_TABS_LIB: copy }, encoding: "utf8" });
    if (clean.status !== 0) { console.log("  the unbroken copy FAILS"); caught = -1; }
  } finally { rmSync(dir, { recursive: true, force: true }); }
  console.log(`controls: ${caught} caught, ${BREAKS.length - caught} missed, of ${BREAKS.length}`);
  process.exit(caught === BREAKS.length ? 0 : 1);
}

const lib = await import(pathToFileURL(LIB).href);
let ran = 0, failed = 0;
const ok = (name: string, got: unknown, want: unknown) => {
  ran++;
  const pass = JSON.stringify(got) === JSON.stringify(want);
  if (!pass) failed++;
  console.log(`  ${pass ? "pass" : "FAIL"}  ${name}${pass ? "" : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`}`);
};
type R = { headline: string; note: string; flag: { tone: string; words: string } | null } | null;
const tone = (r: R) => (r === null ? "loading" : (r.flag?.tone ?? "none"));
const brief = (r: R) => (r === null ? "loading" : [r.headline, r.note, tone(r)]);

const NOW = new Date("2030-01-01T12:00:00Z");
const fresh = "2030-01-01T11:55:00Z", old = "2030-01-01T10:00:00Z";
const loading = { status: "loading" }, error = { status: "error", message: "no" };

// ── the tabs and their addresses ──
const { SERVER_TABS, SITE_TABS, readView, viewHref, serverHref, siteHref } = lib;
ok("a server's tabs", SERVER_TABS.map((t: { key: string }) => t.key), ["overview", "fail2ban", "waf", "cache"]);
ok("a site's tabs", SITE_TABS.map((t: { key: string }) => t.key), ["overview", "php", "cloudflare", "fail2ban", "waf"]);
ok("no view is Overview", readView(SITE_TABS, null), "overview");
ok("an empty view is Overview", readView(SITE_TABS, ""), "overview");
ok("a named view", readView(SITE_TABS, "php"), "php");
ok("a view the page does not have is Overview", readView(SERVER_TABS, "php"), "overview");
ok("the case counts", readView(SITE_TABS, "PHP"), "overview");
ok("a name from Object's prototype is Overview", readView(SITE_TABS, "constructor"), "overview");
ok("Overview is the plain address", serverHref(7), "/servers/7");
ok("asked for by name, still the plain address", siteHref(7, "overview"), "/sites/7");
ok("a server's tab", serverHref(7, "cache"), "/servers/7?view=cache");
ok("a site's tab", siteHref(7, "waf"), "/sites/7?view=waf");
ok("a staging copy's negative id", siteHref(-7, "fail2ban"), "/sites/-7?view=fail2ban");
for (const tabs of [SERVER_TABS, SITE_TABS])
  ok("every address reads back as its own tab", tabs.map((t: { key: string }) => readView(tabs, new URL(viewHref(tabs, "/x", t.key), "http://h").searchParams.get("view"))), tabs.map((t: { key: string }) => t.key));

// ── Fail2Ban ──
const zones = [{ zone_id: "z1", name: "one.example" }];
const f2bServer = (over = {}) => ({
  server_id: 1, reported_at: fresh, fail2ban_present: true, fail2ban_running: true, fail2ban_version: "1.0", token_file_present: true,
  gpcloudflare_conf: true, auth_log_readable: true, server_jails: [], orphan_jails: [], ...over,
});
const jail = (kind: string) => ({ name: `j-${kind}`, kind, running: true, actions: ["gpcloudflare", "iptables-multiport"], cfzone: "z1", reads_auth_log: true, currently_banned: 0, total_banned: 0 });
// The jails name the actions lib/fail2ban.ts looks for, so read them from there.
const f2bLib = await import(pathToFileURL(join(ROOT, "lib/fail2ban.ts")).href);
const actions = [f2bLib.CLOUDFLARE_ACTION, f2bLib.LOCAL_ACTION];
const f2bSite = (site: string, over = {}) => ({
  server_id: 1, site, reported_at: fresh, plugin: "mu", mu_plugin: "ok", plugin_dir: true, configs: true, included: true,
  jails: ["h", "s", "x"].map((k) => ({ ...jail(k), actions })), bans: [], log_lines: [], log_24h: 0, ...over,
});
const f2b = (sites: unknown[], over = {}) => ({ status: "ready", server: f2bServer(over), sites, zones });
const good = f2bSite("one.example");
const pluginOff = f2bSite("one.example", { plugin: "off" });
const localOnly = f2bSite("one.example", { jails: [] });
const broken = f2bSite("one.example", { included: false });

const sf = (d: unknown) => lib.serverFail2BanReport(d, NOW);
ok("server Fail2Ban: loading has no dot", sf(loading), null);
ok("server Fail2Ban: a failed read is amber", brief(sf(error)), ["Could not be read", "The tab shows the error.", "warn"]);
ok("server Fail2Ban: never reported is amber", brief(sf({ status: "ready", server: null, sites: [], zones: [] })), ["Not reported", "The agent has sent no report.", "warn"]);
ok("server Fail2Ban: working", brief(sf(f2b([good]))), ["1 of 1 site working", "0 addresses blocked now.", "none"]);
ok("server Fail2Ban: one address", sf(f2b([f2bSite("one.example", { bans: [{ ip: "192.0.2.1" }] })])).note, "1 address blocked now.");
ok("server Fail2Ban: an old report is amber", tone(sf(f2b([good], { reported_at: old }))), "warn");
ok("server Fail2Ban: not running is red", brief(sf(f2b([good], { fail2ban_running: false }))).slice(0, 1).concat(tone(sf(f2b([good], { fail2ban_running: false })))), ["Not running", "danger"]);
ok("server Fail2Ban: no token file is red and says so", [tone(sf(f2b([localOnly], { token_file_present: false }))), sf(f2b([localOnly], { token_file_present: false })).note], ["danger", "The Cloudflare token file is missing."]);
ok("server Fail2Ban: a broken site is red", brief(sf(f2b([broken]))), ["0 of 1 site working", "1 needs a look.", "danger"]);
ok("server Fail2Ban: a plugin off is amber", brief(sf(f2b([pluginOff, good]))), ["1 of 2 sites working", "1 needs a look.", "warn"]);
ok("server Fail2Ban: local-only is no dot", tone(sf(f2b([localOnly, good]))), "none");
ok("server Fail2Ban: the old account key is amber", brief(sf(f2b([good], { server_jails: [{ name: "wordpress-hard", running: true, actions: ["gpcloudflare"], bans: [] }] }))), ["1 of 1 site working", "A jail uses the old account key.", "warn"]);
ok("server Fail2Ban: a local GridPane jail is no dot", tone(sf(f2b([good], { server_jails: [{ name: "wordpress-hard", running: true, actions: ["iptables"], bans: [] }] }))), "none");
ok("server Fail2Ban: the words are the strip's two lines", sf(f2b([pluginOff])).flag?.words, "0 of 1 site working. 1 needs a look.");

const tf = (d: unknown, host = "one.example", id: number | undefined = 1) => lib.siteFail2BanReport(d, id, host, NOW);
ok("site Fail2Ban: no server is no dot, even while loading", brief(lib.siteFail2BanReport(loading, undefined, "one.example", NOW)), ["No server", "This site is not attached to one.", "none"]);
ok("site Fail2Ban: loading has no dot", tf(loading), null);
ok("site Fail2Ban: a failed read is amber", tone(tf(error)), "warn");
ok("site Fail2Ban: working", brief(tf(f2b([good]))), ["Working", "Bans reach Cloudflare and the server.", "none"]);
ok("site Fail2Ban: a www address finds its folder", tone(tf(f2b([good]), "www.One.example")), "none");
ok("site Fail2Ban: broken is red", tone(tf(f2b([broken]))), "danger");
ok("site Fail2Ban: the dot says why, in the panel's words", /wp-config\.php/.test(tf(f2b([broken])).flag?.words ?? ""), true);
ok("site Fail2Ban: plugin off is amber", tone(tf(f2b([pluginOff]))), "warn");
ok("site Fail2Ban: local-only is no dot", tone(tf(f2b([localOnly]))), "none");
ok("site Fail2Ban: not in the report is amber", tone(tf(f2b([good]), "two.example")), "warn");
ok("site Fail2Ban: an old row is amber", tone(tf(f2b([f2bSite("one.example", { reported_at: old })]))), "warn");

// ── 7G and 8G ──
const wafSite = (over = {}) => ({
  server_id: 1, site: "one.example", reported_at: fresh, waf: "7G", rulesets: { "bad-bots": "on", "bad-remote-host": "off" },
  g8_mode: "none", g8_loaded: false, g8_version: null, g8_log_bytes: null, g8_log_at: null, g7_day: null, g8_day: null, ...over,
});
const waf = (sites: unknown[], at = fresh) => ({ status: "ready", servers: [{ server_id: 1, reported_at: at, agent_format: 1 }], sites });
const day = (total: number, complete = true) => ({ total, complete, already: 0, top: [] });
const weak = wafSite({ rulesets: { "bad-bots": "off" } });
const observing = wafSite({ g8_mode: "observe", g8_loaded: true, g8_day: day(1200) });

const sw = (d: unknown) => lib.serverWafReport(d, NOW);
ok("server 7G: loading has no dot", sw(loading), null);
ok("server 7G: a failed read is amber", tone(sw(error)), "warn");
ok("server 7G: never reported is amber", tone(sw({ status: "ready", servers: [], sites: [] })), "warn");
ok("server 7G: an old report is amber", sw(waf([wafSite()], old)).headline, "Not reported");
ok("server 7G: a report that lists no site is no dot", brief(sw(waf([]))), ["No sites", "The report lists none.", "none"]);
ok("server 7G: all on", tone(sw(waf([wafSite()]))), "none");
ok("server 7G: the headline counts", sw(waf([wafSite()])).headline, "1 of 1 site on 7G");
ok("server 7G: a ruleset off is amber", brief(sw(waf([weak, wafSite({ site: "two.example" })]))), ["2 of 2 sites on 7G", "1 needs a look.", "warn"]);
ok("server 7G: no firewall is red", tone(sw(waf([wafSite({ waf: "off" })]))), "danger");
ok("server 7G: 8G rules not loaded is red", tone(sw(waf([wafSite({ g8_mode: "observe" })]))), "danger");
ok("server 7G: two need a look", sw(waf([weak, wafSite({ site: "two.example", waf: "off" })])).note, "2 need a look.");

const tw = (d: unknown, host = "one.example") => lib.siteWafReport(d, 1, host, NOW);
ok("site 7G: no server is no dot", tone(lib.siteWafReport(loading, undefined, "one.example", NOW)), "none");
ok("site 7G: loading has no dot", tw(loading), null);
ok("site 7G: a failed read is amber", tone(tw(error)), "warn");
ok("site 7G: never reported is amber", tone(tw({ status: "ready", servers: [], sites: [] })), "warn");
ok("site 7G: not in the report is amber", tone(tw(waf([wafSite()]), "two.example")), "warn");
ok("site 7G: an old report is amber", tw(waf([wafSite()], old)).headline, "Not reported");
ok("site 7G: on, no 8G", brief(tw(waf([wafSite()]))), ["7G", "8G is not installed.", "none"]);
ok("site 7G: the default-off ruleset is no dot", tone(tw(waf([wafSite()]))), "none");
ok("site 7G: a ruleset off is amber", brief(tw(waf([weak]))), ["7G", "1 ruleset switched off.", "warn"]);
ok("site 7G: observing gives the figure, not the headline again", brief(tw(waf([observing]))), ["7G, with 8G observing", "8G would block 1,200 in 24 hours.", "none"]);
ok("site 7G: a partly read log says at least", tw(waf([wafSite({ g8_mode: "observe", g8_loaded: true, g8_day: day(1200, false) })])).note, "8G would block at least 1,200 in 24 hours.");
ok("site 7G: observing, nothing", tw(waf([wafSite({ g8_mode: "observe", g8_loaded: true, g8_day: day(0) })])).note, "8G would block nothing in 24 hours.");
ok("site 7G: observing, no log", tw(waf([wafSite({ g8_mode: "observe", g8_loaded: true })])).note, "8G has no log yet.");
ok("site 7G: 8G only is red, as its 7G pill is", brief(tw(waf([wafSite({ waf: "off", g8_mode: "enforce", g8_loaded: true, g8_day: day(3) })]))), ["8G only", "7G is off.", "danger"]);
ok("site 7G: both blocking is amber", brief(tw(waf([wafSite({ g8_mode: "enforce", g8_loaded: true, g8_day: day(3) })]))), ["7G and 8G both blocking", "8G matched 3 in 24 hours.", "warn"]);
ok("site 7G: another firewall is amber and named", brief(tw(waf([wafSite({ waf: "6G" })]))), ["6G, not 7G", "8G is not installed.", "warn"]);
ok("server 7G: another firewall is amber", tone(sw(waf([wafSite({ waf: "6G" })]))), "warn");
ok("server 7G: 8G only is red", tone(sw(waf([wafSite({ waf: "off", g8_mode: "enforce", g8_loaded: true })]))), "danger");
ok("site 7G: 8G idle is amber", brief(tw(waf([wafSite({ g8_mode: "installed" })]))), ["7G", "8G: installed, idle.", "warn"]);
ok("site 7G: no firewall is red", tone(tw(waf([wafSite({ waf: "off" })]))), "danger");

// Never quieter than the panel: every combination of GridPane's setting, ruleset and 8G state.
const wafLib = await import(pathToFileURL(join(ROOT, "lib/waf-status.ts")).href);
const RANK: Record<string, number> = { ok: 0, neutral: 0, none: 0, warn: 1, danger: 2 };
let combos = 0;
const quieter: string[] = [];
for (const w of ["7G", "off", null, "6G"])
  for (const r of ["on", "off"])
    for (const m of ["none", "installed", "observe", "enforce", "new-mode"])
      for (const l of [true, false]) {
        const row = wafSite({ waf: w, rulesets: { "bad-bots": r }, g8_mode: m, g8_loaded: l });
        const panel = Math.max(RANK[wafLib.sevenGMeta(row).tone], RANK[wafLib.eightGMeta(row).tone], wafLib.needsAttention(row) ? 1 : 0);
        combos++;
        if (RANK[tone(tw(waf([row])))] !== panel || RANK[tone(sw(waf([row])))] !== panel) quieter.push([w, r, m, l].join(" "));
      }
ok(`7G: the dots are as loud as the panel in all ${combos} states`, quieter, []);

// ── the code cache ──
const MB = 1048576;
const live = (over = {}) => ({
  enabled: true, full: false, mem: { used: 300 * MB, free: 212 * MB, wasted: 0 }, str: { size: 32 * MB, used: 8 * MB, free: 24 * MB, n: 1000 },
  scripts: 3000, keys: 4000, max_keys: 32531, hits: 1000000, misses: 100, oom: 0, hash: 0, manual: 0,
  cfg: { memory_mb: 512, interned_mb: 32, max_files: 20000, validate: 1, reval: 2, max_wasted: 5, jit: "off" }, php: "8.3",
  start: "2029-12-01T00:00:00Z", last_restart: null, by_site: [], sites_cut: false, ...over,
});
const OPC = (over = {}, liveOver: object | null = {}) => ({
  server_id: 1, php_version: "8.3", reported_at: fresh, pools: 2, sites: ["one.example", "two.example"],
  ini: null, live: liveOver === null ? null : live(liveOver), live_error: null, prev: null, ...over,
});
const full = OPC({}, { full: true, mem: { used: 510 * MB, free: 0, wasted: 2 * MB }, oom: 3 });
const settling = OPC({}, { start: "2030-01-01T11:50:00Z", hits: 50, misses: 100 });
const opc = (versions: unknown[], at = fresh) => ({ status: "ready", servers: [{ server_id: 1, reported_at: at, agent_format: 1 }], versions });
const offRow = OPC({ live_error: "off" }, null), unseen = OPC({ live_error: "error" }, null);

const sc = (d: unknown) => lib.serverCacheReport(d, NOW);
ok("server cache: loading has no dot", sc(loading), null);
ok("server cache: a failed read is amber", tone(sc(error)), "warn");
ok("server cache: never reported is amber", tone(sc({ status: "ready", servers: [], versions: [] })), "warn");
ok("server cache: an old report is amber", sc(opc([OPC()], old)).headline, "Not reported");
ok("server cache: healthy", brief(sc(opc([OPC()]))), ["1 PHP version in use", "Every code cache has room.", "none"]);
ok("server cache: full is red, and names the version", brief(sc(opc([OPC({ php_version: "8.4" }), full]))), ["2 PHP versions in use", "PHP 8.3 full.", "danger"]);
ok("server cache: still settling is no dot", tone(sc(opc([settling]))), "none");
ok("server cache: switched off is red, and names the version", brief(sc(opc([offRow]))), ["1 PHP version in use", "PHP 8.3 off.", "danger"]);
ok("server cache: not readable is amber", tone(sc(opc([unseen]))), "warn");
ok("server cache: no version is no dot", tone(sc(opc([]))), "none");

const tc = (d: unknown, host = "one.example") => lib.siteCacheReport(d, 1, host, NOW);
ok("site cache: no server is no dot", tone(lib.siteCacheReport(loading, undefined, "one.example", NOW)), "none");
ok("site cache: loading has no dot", tc(loading), null);
ok("site cache: a failed read is amber", tone(tc(error)), "warn");
ok("site cache: never reported is amber", tone(tc({ status: "ready", servers: [], versions: [] })), "warn");
ok("site cache: an old report that does not list the site is amber", tc(opc([OPC()], old), "three.example").headline, "Not reported");
ok("site cache: an old report is amber", tc(opc([OPC()], old)).headline, "Not reported");
ok("site cache: healthy", brief(tc(opc([OPC()]))), ["Healthy", "PHP 8.3, shared with 1 other site.", "none"]);
ok("site cache: full is red", [tone(tc(opc([full]))), tc(opc([full])).headline], ["danger", "Full"]);
ok("site cache: settling is no dot", [tc(opc([settling])).headline, tone(tc(opc([settling])))], ["Settling", "none"]);
ok("site cache: switched off is red", brief(tc(opc([offRow]))), ["Off", "PHP 8.3, shared with 1 other site.", "danger"]);
ok("site cache: not readable is amber", tone(tc(opc([unseen]))), "warn");
ok("site cache: a site with no pool listed is no dot", brief(tc(opc([OPC()]), "three.example")), ["Not in the report", "No PHP pool is listed for this site.", "none"]);

// ── Cloudflare ──
const inv = (over = {}) => ({ status: "ready", run: { generated_at: fresh, ingested_at: fresh }, refreshes: [], zone: null as unknown, ...over });
const zone = (klass: string, reach = "proxied", paused = false, grey: string[] = [], over = {}) => inv({ zone: { klass, reach: { reach, grey: grey.map((name) => ({ name })) }, paused }, ...over });
const z = (d: unknown, host = "one.example") => lib.siteZoneReport(d, host, NOW);
const ended = (status: string, at: string) => ({ id: 1, status, finished_at: at, reason: null, held: [], run_dir: null });
ok("zone: loading has no dot", z(loading), null);
ok("zone: a failed read is amber", tone(z(error)), "warn");
ok("zone: no inventory is amber", tone(z({ status: "no-run" })), "warn");
ok("zone: none for this site is no dot", brief(z(inv())), ["No zone", "No Cloudflare zone covers this site.", "none"]);
for (const k of ["standard", "standard-reordered", "variant", "custom"]) ok(`zone: ${k} is no dot`, tone(z(zone(k))), "none");
ok("zone: Variant says so in the strip", z(zone("variant")).headline, "Variant");
ok("zone: no rules is red", brief(z(zone("none"))), ["No custom rules", "The zone has none at all.", "danger"]);
ok("zone: bypassed is red", z(zone("standard", "bypass")).flag?.tone, "danger");
ok("zone: an unidentified front door is no dot", tone(z(zone("standard", "review"))), "none");
ok("zone: paused is red before anything else", z(zone("none", "bypass", true)).headline, "Paused at Cloudflare");

ok("zone: a DNS-only host is red", brief(z(zone("standard", "proxied", false, ["staging.one.example"]), "Staging.One.example")), ["DNS-only", "The zone's rules do not apply here.", "danger"]);
ok("zone: another host being DNS-only is no dot", tone(z(zone("standard", "proxied", false, ["mail.one.example"]))), "none");
const aged = (at: string, refreshes: unknown[] = []) => zone("standard", "proxied", false, [], { run: { generated_at: at, ingested_at: at }, refreshes });
ok("zone: an inventory nine days old is amber", brief(z(aged("2029-12-23T11:00:00Z"))), ["Standard", "The inventory is 9 days old.", "warn"]);
ok("zone: an inventory a month old is red", tone(z(aged("2029-12-01T11:00:00Z"))), "danger");
ok("zone: an old inventory is amber even with no zone", tone(z(inv({ run: { generated_at: "2029-12-23T11:00:00Z", ingested_at: "2029-12-23T11:00:00Z" } }))), "warn");
ok("zone: a held refresh is amber", brief(z(aged("2029-12-31T06:00:00Z", [ended("held", "2030-01-01T06:15:00Z")]))), ["Standard", "The daily refresh is on hold.", "warn"]);
ok("zone: a failing refresh is amber", z(aged("2029-12-31T06:00:00Z", [ended("failed", "2030-01-01T06:15:00Z")])).note, "The daily refresh is failing.");
ok("zone: a quiet refresh is amber", z(aged("2029-12-29T06:15:00Z", [ended("loaded", "2029-12-29T06:15:00Z")])).note, "The daily refresh has not run.");
ok("zone: a refresh that loaded is no dot", tone(z(aged("2030-01-01T06:15:00Z", [ended("loaded", "2030-01-01T06:15:00Z")]))), "none");

// Every flag a screen reader hears holds the strip's headline, so the two cannot disagree.
const flagged = [sf(error), sf(f2b([broken])), tf(f2b([broken])), sw(waf([weak])), tw(waf([weak])), sc(opc([offRow])), tc(opc([offRow])), z(zone("none")), z(zone("standard", "bypass"))] as R[];
ok("every dot's words start with the strip's headline", flagged.map((r) => !!r?.flag && r.flag?.words.startsWith(`${r.headline}. `)), flagged.map(() => true));

console.log(`detail tabs: ${ran} checks, ${failed} failed`);
process.exit(failed ? 1 : 0);
