/**
 * Checks for how the daily WAF refresh says why it loaded nothing.   npm run wafrefresh:test
 *
 *   (no option)  A. what the pages say (lib/waf-refresh.ts)
 *                B. the reasons from the audit log (scripts/waf-hold-reasons.py)
 *                C. the whole job, scripts/waf-refresh.sh, against stand-ins
 *   --controls   break a copy of one file at a time; each break must be caught
 *
 * Nothing leaves this machine. Cloudflare and the database are servers on
 * 127.0.0.1, the home folder is a temporary one, and the scripts run from a copy
 * of the repository that has no .env.local, so the real database cannot be reached.
 */
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const T = mkdtempSync(join(tmpdir(), "waf-refresh-test-"));
process.on("exit", () => rmSync(T, { recursive: true, force: true }));

/** A copy of what the job runs, with nothing of yours in it. */
function copyRepo(at: string) {
  mkdirSync(at, { recursive: true });
  for (const d of ["scripts", "lib"]) cpSync(join(REPO, d), join(at, d), { recursive: true });
  for (const f of ["fleet.config.ts", "package.json", "tsconfig.json"]) if (existsSync(join(REPO, f))) cpSync(join(REPO, f), join(at, f));
  symlinkSync(join(REPO, "node_modules"), join(at, "node_modules"));
}

const swap = (from: string, to: string) => (s: string) => {
  if (!s.includes(from)) throw new Error(`a control found nothing to change: ${from.slice(0, 70)}`);
  return s.replace(from, to);
};
const BREAKS: [string, string, (s: string) => string][] = [
  ["a hold already settled by hand is still shown", "lib/waf-refresh.ts", swap('if (r.status === "loaded" || Date.parse(r.finished_at) <= loaded) break;', 'if (r.status === "loaded") break;')],
  ["the string of holds runs past a run that loaded", "lib/waf-refresh.ts", swap('if (r.status === "loaded" || Date.parse(r.finished_at) <= loaded) break;', "if (Date.parse(r.finished_at) <= loaded) break;")],
  ["a job that stopped reporting says nothing", "lib/waf-refresh.ts", swap('return quiet ? {', 'return false ? {')],
  ["a job is called quiet after a day", "lib/waf-refresh.ts", swap("48 * 3_600_000", "20 * 3_600_000")],
  ["a key in a reason is stored", "lib/waf-refresh.ts", swap("`<${s.length}-char value hidden>`", "s")],
  ["a quote in a folder name breaks out of the command", "lib/waf-refresh.ts", swap("s.replace(/'/g, `'\\\\''`)", "s")],
  ["a zone the log says nothing about counts as explained", "lib/waf-refresh.ts", swap('h.why?.code === "deleted" || h.why?.code === "rules_changed"', 'h.why?.code !== "unreadable"')],
  ["a zone that lost its rules is not held", "lib/waf-refresh.ts", swap("z.nrules > 0 && now.get(z.name) === 0", "false")],
  ["a zone that never had rules is held", "lib/waf-refresh.ts", swap("z.nrules > 0 && now.get(z.name) === 0", "now.get(z.name) === 0")],
  ["another zone's deletion explains this one", "scripts/waf-hold-reasons.py", swap('return kind == "zone" and action.get("type") == "delete" and (same or named)', 'return kind == "zone" and action.get("type") == "delete"')],
  ["a change of settings counts as a deletion", "scripts/waf-hold-reasons.py", swap('kind == "zone" and action.get("type") == "delete" and', 'kind == "zone" and')],
  ["a change to another kind of rule explains lost rules", "scripts/waf-hold-reasons.py", swap(' and meta.get("phase") == RULES_PHASE', "")],
  ["a deletion that failed counts as one", "scripts/waf-hold-reasons.py", swap('if action.get("result") is False: return False\n', "pass\n")],
  ["a log that could not be read is called empty", "scripts/waf-hold-reasons.py", swap("unread = True; continue", "continue")],
  ["a log with more than one page is called empty", "scripts/waf-hold-reasons.py", swap("if not hits and len(got) >= PER_PAGE: unread = True", "pass")],
  ["an account list that could not be read reads as no account", "scripts/waf-hold-reasons.py", swap('if not d.get("success") or not isinstance(got, list): return None\n        for a', 'if not d.get("success") or not isinstance(got, list): return out\n        for a')],
  ["the log is read from before the run on screen", "scripts/waf-hold-reasons.py", swap("timedelta(hours=1)", "timedelta(days=400)")],
  ["who made the change is stored by email", "scripts/waf-hold-reasons.py", swap('"by": who(last)}', '"by": (last.get("actor") or {}).get("email")}')],
  ["a held run is recorded as a failed one", "scripts/record-waf-refresh.ts", swap('held.length > 0 ? "held" : "failed"', '"failed"')],
  ["a held run is recorded without the line that loads it", "scripts/record-waf-refresh.ts", swap("acceptCommand(repoRoot, run) : null", "null : null")],
  ["old records are never removed", "scripts/record-waf-refresh.ts", swap('.delete().lt("finished_at", cutoff)', '.select("id").lt("finished_at", cutoff)')],
  ["a dry run is recorded", "scripts/waf-refresh.sh", swap('  [ -n "$DRY" ] && return 0\n', "")],
  ["a run that loads is not recorded", "scripts/waf-refresh.sh", swap("\nrecord loaded\n", "\n")],
  ["a run that stops is not recorded", "scripts/waf-refresh.sh", swap('; record failed "${REASON:-$*}"; exit 1', "; exit 1")],
  ["yesterday's outcome is recorded for a run that failed", "scripts/waf-refresh.sh", (s) => swap('  rm -f "$OUTCOME"; DETAIL="" REASON=""\n', '  DETAIL="" REASON=""\n')(swap('OUTCOME="$RUN/refresh-outcome.json"; rm -f "$OUTCOME"\n', 'OUTCOME="$RUN/refresh-outcome.json"\n')(s))],
  ["what the inventory complained of is not recorded", "scripts/waf-refresh.sh", swap('"${2:-}${DETAIL:+: $DETAIL}"', '"${2:-}"')],
  ["the job fails when it cannot record", "scripts/waf-refresh.sh", swap('||\n    say "how this run ended could not be recorded for the WAF pages (reason above)"', '||\n    exit 7')],
  ["the bell is told of the same hold every day", "lib/waf-refresh.ts", swap("if (!last || last.status !== made.status) return true;", "return true;")],
  ["a zone that joins a hold is not news", "lib/waf-refresh.ts", swap("return made.held.some((h) => !known.has(`${h.kind} ${h.zone}`));", "return false;")],
  ["a hold loaded by hand keeps the next one quiet", "lib/waf-refresh.ts", swap("if (loadedAt && Date.parse(last.finished_at) <= Date.parse(loadedAt)) return true;", "")],
  ["a refresh that goes from held to failing is not news", "lib/waf-refresh.ts", swap("if (!last || last.status !== made.status) return true;", "if (!last) return true;")],
  ["the bell is never told", "scripts/record-waf-refresh.ts", swap("if (isNews({ status, held }, rows, loadedAt)) {", "if (false) {")],
  ["the bell is told as an ordinary entry", "scripts/record-waf-refresh.ts", swap('level: "warning"', 'level: "info"')],
  ["a bell that cannot be written reads as a run not recorded", "scripts/record-waf-refresh.ts", swap("if (told.error) console.error(", "if (told.error) fail(")],
  ["the ingest leaves no outcome when it holds", "scripts/ingest-waf-report.ts", swap("if (outcomeFile) {", "if (false) {")],
  ["a rule with a note in it is stored", "scripts/waf-ip-rules.ts", swap('!sameKeys(r, ["ip", "mode", "kind", "scope"])', "false")],
  ["a database without the columns stops the ingest", "scripts/ingest-waf-report.ts", swap("  if (ip.missing) {\n", '  if (ip.missing) {\n    fail("no ip_rules column");\n')],
  ["IP rules left by an earlier run are stored", "scripts/ingest-waf-report.ts", swap("statSync(ipRulesPath).mtimeMs < statSync(reportPath).mtimeMs", "false")],
  ["a zone the report did not load gets rules written", "scripts/waf-ip-rules.ts", swap("if (!zoneIds.has(z.zone_id)) continue;", "")],
];

if (process.argv.includes("--controls")) {
  const self = (root: string) => new Promise<{ out: string; err: string }>((done) => {
    const p = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", join(root, "scripts/test-waf-refresh.ts")]);
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
    p.on("close", () => done({ out, err }));
  });
  const count = (out: string) => /(\d+) checks, (\d+) failed/.exec(out);
  // Every break is judged against a copy that is not broken: that one must pass first.
  const whole = join(T, "whole"); copyRepo(whole);
  const base = count((await self(whole)).out);
  if (!base || Number(base[2]) !== 0) { console.log(`controls: the unbroken copy does not pass (${base?.[0] ?? "it did not finish"})`); process.exit(1); }
  let caught = 0;
  for (const [i, [name, file, edit]] of BREAKS.entries()) {
    const root = join(T, `broken-${i}`); copyRepo(root);
    writeFileSync(join(root, file), edit(readFileSync(join(root, file), "utf8")));
    const r = await self(root);
    const m = count(r.out);
    const ok = !!m && Number(m[2]) > 0 && Number(m[2]) < Number(m[1]);
    if (ok) caught++;
    console.log(`  ${ok ? "caught" : "MISSED"}  ${name}  (${m ? `${m[2]} of ${m[1]} failing` : "the run did not finish: " + r.err.trim().split("\n").pop()})`);
    rmSync(root, { recursive: true, force: true });
  }
  console.log(`controls: ${caught} caught, ${BREAKS.length - caught} missed, of ${BREAKS.length} (the unbroken copy: ${base[0]})`);
  process.exit(caught === BREAKS.length ? 0 : 1);
}

const lib = await import(pathToFileURL(join(REPO, "lib/waf-refresh.ts")).href);
let ran = 0, failed = 0;
function t(name: string, got: unknown, want: unknown) {
  ran++;
  const good = JSON.stringify(got) === JSON.stringify(want);
  if (!good) failed++;
  console.log(`  ${good ? "PASS" : "FAIL"}  ${name}${good ? "" : `\n          got  ${JSON.stringify(got)}\n          want ${JSON.stringify(want)}`}`);
}

/* ── A. what the pages say ──────────────────────────────────────────────────── */
console.log("A. what the pages say");
{
  const NOW = Date.parse("2026-11-30T16:00:00Z");
  const day = (d: number, status = "held", id = d) => ({ id, finished_at: `2026-11-${String(d).padStart(2, "0")}T12:19:00Z`, status, run_dir: "r", reason: null, held: [], accept_command: null });
  const loadedAt = "2026-11-20T12:16:30Z";
  const say = (rows: unknown[], at: string | null = loadedAt, now = NOW) => {
    const n = lib.refreshNotice(at, rows, now);
    return n && { kind: n.kind, since: n.since?.slice(0, 10) ?? null, runs: n.runs, quiet: n.quiet };
  };
  t("no record at all: nothing to say", say([]), null);
  t("the newest run loaded: nothing to say", say([day(30, "loaded")], "2026-11-30T12:19:00Z"), null);
  t("ten holds in a row: held, since the first", say([30, 29, 28, 27, 26, 25, 24, 23, 22, 21].map((d) => day(d))), { kind: "held", since: "2026-11-21", runs: 10, quiet: false });
  t("rows in any order give the same answer", say([21, 30, 25].map((d) => day(d))), { kind: "held", since: "2026-11-21", runs: 3, quiet: false });
  t("loading a held run by hand settles it", say([30, 29].map((d) => day(d)), "2026-11-30T15:54:00Z"), null);
  t("a hold after that one is new", say([30, 29].map((d) => day(d)), "2026-11-29T15:00:00Z"), { kind: "held", since: "2026-11-30", runs: 1, quiet: false });
  t("a run that loaded ends the string", say([day(30), day(29), day(28, "loaded"), day(27)], "2026-11-01T00:00:00Z"), { kind: "held", since: "2026-11-29", runs: 2, quiet: false });
  t("a failed run after holds: failing, and the string goes on", say([day(30, "failed"), day(29)]), { kind: "failed", since: "2026-11-29", runs: 2, quiet: false });
  t("a hold nobody has run since: held, and quiet", say([day(26)]), { kind: "held", since: "2026-11-26", runs: 1, quiet: true });
  t("the newest run loaded three days ago: quiet", say([day(27, "loaded")], "2026-11-27T12:19:00Z"), { kind: "quiet", since: null, runs: 0, quiet: true });
  t("CONTROL yesterday's run is not quiet", say([day(29, "loaded")], "2026-11-29T12:19:00Z"), null);
  t("nothing was ever loaded: a hold still shows", say([day(30)], null), { kind: "held", since: "2026-11-30", runs: 1, quiet: false });

  const prev = [{ name: "b.example", nrules: 5, zone_id: "z1", account: "A" }, { name: "a.example", nrules: 0 }, { name: "c.example", nrules: 2 }];
  t("held: gone, and lost every rule", lib.heldZones(prev, [{ name: "b.example", nrules: 0 }, { name: "c.example", nrules: 1 }]).map((h: { zone: string; kind: string }) => `${h.zone} ${h.kind}`), ["a.example gone", "b.example rules_gone"]);
  t("CONTROL a zone that never had rules is not held for having none", lib.heldZones(prev, prev), []);
  t("a held zone keeps its id, account and rule count", lib.heldZones([prev[0]], [])[0], { zone: "b.example", zone_id: "z1", had: 5, account: "A", kind: "gone" });

  const H = (why: unknown, kind = "gone", had = 0) => ({ zone: "z.example", kind, had, account: "Acme", why });
  const w = (h: unknown) => lib.heldReason(h, (iso: string) => iso.slice(0, 10));
  t("deleted by a person", w(H({ code: "deleted", at: "2026-11-25T22:24:40Z", by: "user" })), "Someone with access to the account deleted it on 2026-11-25.");
  t("deleted by Cloudflare", w(H({ code: "deleted", at: "2026-11-24T02:38:32Z", by: "cloudflare" })), "Cloudflare removed it from the account on 2026-11-24. That usually follows a move to another account or a nameserver change.");
  t("rules changed by a person", w(H({ code: "rules_changed", at: "2026-11-20T22:22:53Z", by: "user" }, "rules_gone", 5)), "Someone with access to the account changed its custom rules on 2026-11-20.");
  t("no entry in the log: check before accepting", [w(H({ code: "none_logged" })), w(H({ code: "none_logged" }, "rules_gone", 5))].map((s: string) => s.includes("before accepting")), [true, true]);
  t("the account is out of sight, and named", w(H({ code: "account_gone" })), "The token can no longer see the account the zone was in (Acme).");
  t("the log was unreadable, or never asked", [w(H({ code: "unreadable" })).includes("could not be read"), w(H(null)).includes("not recorded")], [true, true]);
  t("what changed", [lib.heldChange(H(null, "rules_gone", 1)), lib.heldChange(H(null, "gone", 5)), lib.heldChange(H(null))], ["Had 1 rule, now has none.", "No longer in Cloudflare’s list. It had 5 rules.", "No longer in Cloudflare’s list. It had no rules."]);
  t("every zone explained", lib.allExplained([H({ code: "deleted" }), H({ code: "rules_changed" })]), true);
  t("CONTROL one zone the log does not explain", lib.allExplained([H({ code: "deleted" }), H({ code: "none_logged" })]), false);
  t("CONTROL no zones is not explained", lib.allExplained([]), false);

  const zoneA = H({ code: "deleted", at: "2026-11-25T22:24:40Z", by: "user" }), zoneB = { ...zoneA, zone: "y.example" };
  const was = (d: number, status: string, held: unknown[] = []) => ({ ...day(d, status), held });
  const news = (status: string, held: unknown[], before: unknown[], at: string | null = loadedAt) => lib.isNews({ status, held }, before, at);
  t("bell: the first run ever held", news("held", [zoneA], []), true);
  t("bell: held after a run that loaded", news("held", [zoneA], [was(29, "loaded")]), true);
  t("bell: the same hold the next day is not news", news("held", [zoneA], [was(29, "held", [zoneA])]), false);
  t("bell: nor is a hold with fewer zones", news("held", [zoneA], [was(29, "held", [zoneA, zoneB])]), false);
  t("bell: a zone joins the hold", news("held", [zoneA, zoneB], [was(29, "held", [zoneA])]), true);
  t("bell: a zone held for another reason", news("held", [{ ...zoneA, kind: "rules_gone" }], [was(29, "held", [zoneA])]), true);
  t("bell: the hold before was loaded by hand since", news("held", [zoneA], [was(29, "held", [zoneA])], "2026-11-29T15:00:00Z"), true);
  t("bell: from held to failing, and back", [news("failed", [], [was(29, "held", [zoneA])]), news("held", [zoneA], [was(29, "failed")])], [true, true]);
  t("bell: failing again is not news", news("failed", [], [was(29, "failed")]), false);
  t("bell: judged against the newest run, in any order", news("held", [zoneA], [was(28, "loaded"), was(29, "held", [zoneA])]), false);
  t("bell: a run that loaded is never news", news("loaded", [], [was(29, "held", [zoneA])]), false);
  const msg = lib.newsMessage({ status: "held", held: [zoneA, zoneB], reason: null }, (iso: string) => iso.slice(0, 10)).split("\n");
  t("bell: the entry has a title, each zone and its reason", [msg[0].startsWith("[Cloudflare refresh on hold] 2 zones changed"), msg[1], msg.length], [true, "z.example: No longer in Cloudflare’s list. It had no rules. Someone with access to the account deleted it on 2026-11-25.", 4]);
  t("bell: a long list is cut and counted", lib.newsMessage({ status: "held", held: Array(25).fill(zoneA), reason: null }, String).split("\n").slice(21), ["and 5 more", "The Cloudflare page has the command that loads it."]);

  t("a reason hides what looks like a key", lib.safeReason("refused\n  token abcDEF123456abcDEF123456abcDEF here"), "refused token <30-char value hidden> here");
  t("CONTROL a folder and a file name stay readable", lib.safeReason("cannot read ~/.config/fleet/cloudflare-token-command"), "cannot read ~/.config/fleet/cloudflare-token-command");
  t("a long reason is cut", lib.safeReason("x y ".repeat(400)).length, 400);
  const cmd = lib.acceptCommand("/tmp/O'Brien repo", "/tmp/a $(touch pwned) b");
  const echoed = spawnSync("/bin/bash", ["-c", cmd.replace(/^cd /, "printf '%s\\n' ").replace(" && npm run waf:ingest -- ", " ")], { encoding: "utf8" }).stdout;
  t("the command reaches the shell as it was written", echoed.split("\n").slice(0, 2), ["/tmp/O'Brien repo", "/tmp/a $(touch pwned) b"]);
}

/* ── the stand-ins ──────────────────────────────────────────────────────────── */
type Row = Record<string, unknown>;
const servers: Server[] = [];
async function listen(handler: (path: string, method: string, body: string, headers: Record<string, unknown>) => [number, unknown]) {
  const s = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const [code, out] = handler(req.url ?? "", req.method ?? "", body, req.headers);
      const n = Array.isArray(out) ? out.length : 0;
      res.writeHead(code, { "content-type": "application/json", "content-range": n ? `0-${n - 1}/${n}` : "*/0" });
      res.end(req.method === "HEAD" ? undefined : JSON.stringify(out));
    });
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
const EMAIL = "someone@example.test", IP = "203.0.113.9";
const entry = (zone: string, when: string, type: string, action: string, by = "user", more: Row = {}) => ({
  when, action: { type: action, result: true }, resource: { type, id: more.id ?? "r" },
  actor: { type: by, email: EMAIL, ip: IP }, metadata: { zone_name: zone, ...(more.phase ? { phase: more.phase } : {}) },
  ...(more.failed ? { action: { type: action, result: false } } : {}),
});
const PHASE = "http_request_firewall_custom";
const audit: { accounts: "ok" | "down"; log: Record<string, unknown[] | "down">; asked: string[] } = { accounts: "ok", log: {}, asked: [] };
const CF = await listen((path) => {
  audit.asked.push(path);
  const u = new URL(path, "http://x");
  if (u.pathname.endsWith("/accounts")) return audit.accounts === "ok" ? [200, { success: true, result: [{ name: "Acme", id: "acct1" }] }] : [403, { success: false, errors: [{ code: 10000 }] }];
  if (u.pathname.endsWith("/audit_logs")) {
    const log = audit.log[u.searchParams.get("zone.name") ?? ""] ?? [];
    return log === "down" ? [403, { success: false, errors: [{ code: 10000 }] }] : [200, { success: true, result: log }];
  }
  return [404, { success: false, errors: [{ code: 7000 }] }];
});
const TOKEN = "made-up-read-token-for-tests-0001";
const run = (cmd: string, args: string[], env: Record<string, string>, cwd: string) =>
  new Promise<{ code: number | null; out: string }>((done) => {
    const p = spawn(cmd, args, { cwd, env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv });
    let out = "";
    p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d));
    p.on("close", (code) => done({ code, out }));
  });
const root = join(T, "repo with a space"); copyRepo(root);
const home = join(T, "home"); mkdirSync(join(home, ".local", "bin"), { recursive: true });
const baseEnv = { HOME: home, WAF_API_BASE: `${CF}/client/v4`, FLEET_CF_TOKEN_ALL_READ: TOKEN };

/* ── B. the reasons from the audit log ──────────────────────────────────────── */
console.log("B. the reasons from the audit log");
{
  const file = join(T, "outcome.json");
  const held = (zone: string, kind = "gone", account = "Acme") => ({ zone, zone_id: `id-${zone}`, kind, had: 5, account });
  const ask = async (list: unknown[], since: string | null = "2026-11-20T12:16:30.123+00:00", env: Record<string, string> = {}) => {
    audit.asked = [];
    writeFileSync(file, JSON.stringify({ status: "held", reason: "r", since, held: list }));
    const r = await run("python3", [join(root, "scripts/waf-hold-reasons.py"), file], { ...baseEnv, ...env }, root);
    const text = readFileSync(file, "utf8");
    return { r, text, why: JSON.parse(text).held.map((h: { why?: { code: string; at?: string; by?: string } }) => h.why && [h.why.code, h.why.at ?? null, h.why.by ?? null].join(" ")) };
  };
  audit.log = {
    "byuser.example": [entry("byuser.example", "2026-11-25T22:20:00Z", "dns.record", "delete"), entry("byuser.example", "2026-11-25T22:24:40Z", "zone", "delete")],
    "bycf.example": [entry("bycf.example", "2026-11-24T02:38:32Z", "zone", "delete", "Cloudflare")],
    "norules.example": [entry("norules.example", "2026-11-20T22:22:53Z", "rulesets", "rulesets_update", "user", { phase: PHASE }), entry("norules.example", "2026-11-21T01:00:00Z", "rulesets", "rulesets_update", "user", { phase: "http_request_cache_settings" })],
    "silent.example": [entry("silent.example", "2026-11-25T00:00:00Z", "zone", "change_setting")],
    "neighbor.example": [entry("other.example", "2026-11-25T00:00:00Z", "zone", "delete", "user", { id: "id-other" })],
    "tried.example": [entry("tried.example", "2026-11-25T00:00:00Z", "zone", "delete", "user", { failed: true })],
    "closed.example": "down",
    "busy.example": Array.from({ length: 1000 }, () => entry("busy.example", "2026-11-25T00:00:00Z", "dns.record", "update")),
    "onlycache.example": [entry("onlycache.example", "2026-11-21T01:00:00Z", "rulesets", "rulesets_update", "user", { phase: "http_request_cache_settings" })],
    "renamed.example": [entry("was-called.example", "2026-11-25T00:00:00Z", "zone", "delete", "user", { id: "id-renamed.example" })],
  };
  const a = await ask([held("byuser.example"), held("bycf.example"), held("norules.example", "rules_gone"), held("silent.example"), held("neighbor.example"), held("tried.example"), held("closed.example"), held("busy.example"), held("elsewhere.example", "gone", "Gone Ltd"), held("onlycache.example", "rules_gone"), held("renamed.example")]);
  t("each zone gets its own reason", a.why, [
    "deleted 2026-11-25T22:24:40Z user", "deleted 2026-11-24T02:38:32Z cloudflare", "rules_changed 2026-11-20T22:22:53Z user",
    "none_logged  ", "none_logged  ", "none_logged  ", "unreadable  ", "unreadable  ", "account_gone  ", "none_logged  ", "deleted 2026-11-25T00:00:00Z user",
  ]);
  t("it ends well", a.r.code, 0);
  t("no email, address or token is written or printed", [EMAIL, IP, TOKEN].filter((s) => a.text.includes(s) || a.r.out.includes(s)), []);
  t("the log is read from an hour before the run on screen", audit.asked.filter((p) => p.includes("audit_logs")).every((p) => p.includes("since=2026-11-20T11:16:30Z")), true);
  t("CONTROL the log was asked once for each zone in sight", audit.asked.filter((p) => p.includes("audit_logs")).length, 10);
  audit.accounts = "down";
  t("the account list cannot be read: the reason is unreadable, not a lost account", (await ask([held("byuser.example")])).why, ["unreadable  "]);
  audit.accounts = "ok";
  t("with no token: unreadable, and the file still stands", (await ask([held("byuser.example")], null, { FLEET_CF_TOKEN_ALL_READ: "" })).why, ["unreadable  "]);
  const bad = await run("python3", [join(root, "scripts/waf-hold-reasons.py"), join(T, "not-there.json")], baseEnv, root);
  t("a file that is not there: exit 1", bad.code, 1);
}

/* ── C. the whole job ───────────────────────────────────────────────────────── */
console.log("C. the whole job, against stand-ins");
{
  // A database: the zones on screen, the run they came from, and the new table.
  const db: { zones: Row[]; runs: Row[]; refreshes: Row[]; earlier: Row[]; bell: Row[]; bellDown: boolean; pruned: string[]; table: boolean; loads: number; ipColumn: boolean; ipWrites: Row[] } = { zones: [], runs: [], refreshes: [], earlier: [], bell: [], bellDown: false, pruned: [], table: true, loads: 0, ipColumn: true, ipWrites: [] };
  const DB = await listen((path, method, body) => {
    const u = new URL(path, "http://x");
    const single = (r: Row | undefined) => [r ? 200 : 406, r ?? { message: "none" }] as [number, unknown];
    if (u.pathname.endsWith("/cloudflare_zones") && method === "PATCH") {
      if (!db.ipColumn) return [400, { code: "PGRST204", message: "Could not find the 'ip_rules' column of 'cloudflare_zones' in the schema cache" }];
      db.ipWrites.push({ zone_id: (u.searchParams.get("zone_id") ?? "").replace(/^eq\./, ""), ...JSON.parse(body) });
      return [200, []];
    }
    if (u.pathname.endsWith("/cloudflare_zones")) return [200, u.searchParams.has("run_id") ? db.zones.filter((z) => z.run_id === 7) : db.zones];
    if (u.pathname.endsWith("/cloudflare_waf_runs")) return [200, db.runs];
    if (u.pathname.endsWith("/rpc/ingest_cloudflare_waf")) {
      db.loads++;
      db.zones = (JSON.parse(body).p_zones as Row[]).map((z) => ({ name: z.name, nrules: z.nrules, run_id: 7 }));
      return [200, { changed: true, run_id: 7, removed: [] }];
    }
    if (u.pathname.endsWith("/system_logs")) { if (db.bellDown) return [500, { message: "bell is down" }]; db.bell.push(JSON.parse(body)); return [201, []]; }
    if (u.pathname.endsWith("/cloudflare_waf_refreshes")) {
      if (!db.table) return [404, { code: "PGRST205", message: "Could not find the table 'public.cloudflare_waf_refreshes' in the schema cache" }];
      if (method === "POST") { db.refreshes.push(JSON.parse(body)); return [201, { id: db.refreshes.length }]; }
      if (method === "DELETE") { db.pruned.push(u.searchParams.get("finished_at") ?? ""); return [200, []]; }
      return [200, db.earlier];
    }
    return single(undefined);
  });
  // The job asks whether Cloudflare can be reached with curl, and waits with sleep.
  writeFileSync(join(home, ".local/bin/curl"), `#!/bin/bash\nfor a in "$@"; do case "$a" in https://api.cloudflare.com/*) exit 0 ;; esac; done\nexec /usr/bin/curl "$@"\n`);
  writeFileSync(join(home, ".local/bin/sleep"), "#!/bin/bash\nexit 0\n");
  for (const f of ["curl", "sleep"]) chmodSync(join(home, ".local/bin", f), 0o755);
  let made = 0;
  const zone = (n: number) => ({ zone_id: (++made).toString(16).padStart(32, "0"), plan: "Free", acct: "Acme", paused: false, nrules: n, ratelimit_rules: 0, version: "1", updated: "2026-11-01", profile: null, klass: n ? "custom" : "none", comparable: false, core_fp: null, order: [], order_matches: null, findings: [], reach: { reach: "proxied" },
    rules: Array.from({ length: n }, () => ({ desc: "d", action: "block", enabled: true, role: "x", chars: 4, expr: "true", expr_masked: false, clauses: ["true"] })) });
  const inventory = (body: string) => { const f = join(T, "inventory.py"); writeFileSync(f, body); return f; };
  const writes = (report: Row, ipRules?: string) => inventory(`import json, os, sys\nos.makedirs(sys.argv[2], exist_ok=True)\nopen(os.path.join(sys.argv[2], "report.json"), "w").write(${JSON.stringify(JSON.stringify(report))})\n` +
    (ipRules === undefined ? "" : `open(os.path.join(sys.argv[2], "ip-rules.json"), "w").write(${JSON.stringify(ipRules)})\n`));
  const job = async (inv: string, args: string[] = []) => {
    db.refreshes = []; db.bell = []; db.pruned = []; db.loads = 0; db.ipWrites = [];
    const r = await run("/bin/bash", [join(root, "scripts/waf-refresh.sh"), ...args], { ...baseEnv, WAF_INVENTORY: inv, NEXT_PUBLIC_SUPABASE_URL: DB, SUPABASE_SERVICE_ROLE_KEY: "made-up-service-key", NODE_PATH: "" }, root);
    return { ...r, row: db.refreshes[0] as Row | undefined };
  };
  const onScreen = () => { db.zones = [{ name: "keep.example", nrules: 2, zone_id: "a", account: "Acme" }, { name: "byuser.example", nrules: 0, zone_id: "id-byuser.example", account: "Acme" }, { name: "norules.example", nrules: 5, zone_id: "b", account: "Acme" }]; db.runs = [{ id: 1, generated_at: "2026-11-20T12:16:30+00:00" }]; };

  onScreen();
  const h = await job(writes({ "keep.example": zone(2), "norules.example": zone(0) }));
  t("a held run: the job stops, loads nothing and records one row", [h.code, db.loads, db.refreshes.length], [1, 0, 1]);
  t("  ...as held, with each zone and why", [h.row?.status, (h.row?.held as { zone: string; kind: string; had: number; why: { code: string; by: string } }[] | undefined)?.map((x) => `${x.zone} ${x.kind} ${x.had} ${x.why?.code} ${x.why?.by}`)], ["held", ["byuser.example gone 0 deleted user", "norules.example rules_gone 5 rules_changed user"]]);
  t("  ...and the line that loads it, quoted", [String(h.row?.accept_command).includes("/repo with a space' && npm run waf:ingest -- '/"), /-waf-daily'$/.test(String(h.row?.accept_command))], [true, true]);
  t("  ...with no reason text, and records older than 90 days removed", [h.row?.reason, db.pruned.length, /^lt\.20/.test(db.pruned[0] ?? "")], [null, 1, true]);
  t("  ...and neither the token nor the key printed", [TOKEN, "made-up-service-key", EMAIL].filter((s) => h.out.includes(s)), []);

  t("  ...and the bell is told once, as an open problem that links to the page", [db.bell.length, db.bell[0]?.level, db.bell[0]?.site_url, String(db.bell[0]?.message).startsWith("[Cloudflare refresh on hold] 2 zones"), "is_read" in (db.bell[0] ?? {})], [1, "warning", lib.REFRESH_LOG_TARGET, true, false]);
  t("  ...with no email or address in it", [EMAIL, IP].filter((x) => String(db.bell[0]?.message).includes(x)), []);

  onScreen();
  db.earlier = [{ id: 1, finished_at: "2026-11-29T12:19:00Z", status: "held", held: h.row?.held, run_dir: "r", reason: null, accept_command: null }];
  const again = await job(writes({ "keep.example": zone(2), "norules.example": zone(0) }));
  t("the same hold the next day: recorded, and the bell is not told again", [again.row?.status, db.bell.length], ["held", 0]);
  db.earlier = [];

  onScreen(); db.bellDown = true;
  const noBell = await job(writes({ "keep.example": zone(2), "norules.example": zone(0) }));
  t("the bell cannot be written: the run is still recorded, and the log says so", [noBell.row?.status, noBell.out.includes("not added to the bell"), noBell.out.includes("could not be recorded"), db.pruned.length], ["held", true, false, 1]);
  db.bellDown = false;

  onScreen();
  const f = await job(inventory(`import sys\nsys.exit("could not read the custom rules for keep.example (HTTP 403; 9109) after 4 tries.")\n`));
  t("an inventory that fails: recorded as failed, with what it said, not the held run before it", [f.code, db.refreshes.length, f.row?.status, f.row?.reason, f.row?.accept_command], [1, 1, "failed", "the inventory script failed, twice: could not read the custom rules for keep.example (HTTP 403; 9109) after 4 tries.", null]);
  t("  ...and its own message still reaches the log", f.out.includes("could not read the custom rules"), true);
  t("  ...and the bell says the refresh is failing", [db.bell.length, String(db.bell[0]?.message).startsWith("[Cloudflare refresh failing] The daily refresh loaded nothing: the inventory script failed")], [1, true]);

  onScreen();
  const b = await job(writes({ "keep.example": { ...zone(2), nrules: 3 } }));
  t("a report that fails its checks: failed, with why", [b.code, b.row?.status, /^The report failed \d+ check/.test(String(b.row?.reason))], [1, "failed", true]);

  onScreen();
  const s = await job(writes({ "keep.example": zone(1) }));
  t("a report with less than half the zones: failed, and says the flag", [s.code, s.row?.status, String(s.row?.reason).includes("--allow-shrink")], [1, "failed", true]);

  onScreen();
  const dry = await job(writes({ "keep.example": zone(2) }), ["--dry-run"]);
  t("a dry run records nothing", [dry.code, db.refreshes.length], [0, 0]);

  onScreen();
  const good = await job(writes({ "keep.example": zone(2), "byuser.example": zone(0), "norules.example": zone(5) }));
  t("a run that loads is recorded as loaded", [good.code, db.loads, good.row?.status, good.row?.held, good.row?.accept_command], [0, 1, "loaded", [], null]);
  t("  ...and the bell says nothing", db.bell.length, 0);

  onScreen(); db.table = false;
  const noTable = await job(writes({ "keep.example": zone(2), "byuser.example": zone(0), "norules.example": zone(5) }));
  t("no table yet: the run still loads, and the log says which file to apply", [noTable.code, db.loads, noTable.out.includes("20261130000000_waf_refreshes.sql"), noTable.out.includes("WAF refresh finished")], [0, 1, true, true]);
  db.table = true;

  // Each zone's IP Access Rules, from ip-rules.json beside the report.
  const three = { "keep.example": zone(2), "byuser.example": zone(0), "norules.example": zone(5) };
  const idOf = (n: keyof typeof three) => three[n].zone_id;
  const rule = { ip: "203.0.113.7", mode: "block", kind: "permanent", scope: "zone" };
  const ipFile = (zones: Row, extra: Row = {}) => JSON.stringify({ read_at: "2026-12-03T06:15:00Z", zones, ...extra });
  const fileOf = {
    "keep.example": { zone_id: idOf("keep.example"), ip_rules: [rule] },
    "byuser.example": { zone_id: idOf("byuser.example"), ip_rules: [] },
    "norules.example": { zone_id: idOf("norules.example"), ip_rules: null },
    "notloaded.example": { zone_id: "f".repeat(32), ip_rules: [rule] },
  };
  onScreen();
  const ipGood = await job(writes(three, ipFile(fileOf)));
  const byId = Object.fromEntries(db.ipWrites.map((w) => [w.zone_id, w]));
  t("ip rules: stored on each zone the report loaded, with the time read; a zone it did not load is left alone",
    [ipGood.code, db.ipWrites.length, byId[idOf("keep.example")]?.ip_rules, byId[idOf("byuser.example")]?.ip_rules, byId[idOf("norules.example")]?.ip_rules, byId["f".repeat(32)], byId[idOf("keep.example")]?.ip_rules_read_at, ipGood.out.includes("ip rules    stored on 3 zones")],
    [0, 3, [rule], [], null, undefined, "2026-12-03T06:15:00Z", true]);

  onScreen(); db.ipColumn = false;
  const ipNoColumn = await job(writes(three, ipFile(fileOf)));
  t("ip rules: no column yet: the report still loads, the run is recorded as loaded, and the log names the file to apply",
    [ipNoColumn.code, db.loads, ipNoColumn.row?.status, ipNoColumn.out.includes("20261203000000_cloudflare_ip_rules.sql")], [0, 1, "loaded", true]);
  db.ipColumn = true;

  onScreen();
  const noted = { ...fileOf, "keep.example": { zone_id: idOf("keep.example"), ip_rules: [{ ...rule, notes: `Acme permanent block: ${EMAIL}` }] } };
  const ipBad = await job(writes(three, ipFile(noted)));
  t("ip rules: a rule carrying a note is refused: nothing stored, nothing printed from it, and the report still loads",
    [ipBad.code, db.loads, db.ipWrites.length, ipBad.out.includes("ip rules    NOT stored"), ipBad.out.includes(EMAIL)], [0, 1, 0, true, false]);

  onScreen();
  const ipNone = await job(writes(three));
  t("ip rules: an inventory that writes no ip-rules.json: the one an earlier run left in the folder is not stored, and the report loads",
    [ipNone.code, db.loads, db.ipWrites.length, ipNone.out.includes("from an earlier run")], [0, 1, 0, true]);

  onScreen();
  const ipExtra = await job(writes(three, ipFile(fileOf, { owner: "someone" })));
  t("ip rules: a file with anything else at the top is refused", [ipExtra.code, db.ipWrites.length], [0, 0]);
}
for (const s of servers) s.close();
console.log(`\n${ran} checks, ${failed} failed`);
process.exit(failed ? 1 : 0);
