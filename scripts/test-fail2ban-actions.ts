/**
 * Checks for lib/fail2ban-actions.ts.   npm run f2bactions:test   (add --controls for the controls only)
 *
 * The generated scripts are RUN, under bash, against stand-ins for
 * fail2ban-client, curl (a fake Cloudflare that keeps its rules in a file and
 * refuses a second rule for one address, as the real one does), ufw,
 * iptables, nginx and gp. The server paths in each script are moved into a
 * scratch folder by rewriting them, so the script under test is byte for byte
 * the one a server gets, apart from those paths.
 *
 * Every branch that decides what happens to a Cloudflare rule is reached with a
 * planted rule, and each run is judged by its RESULT line AND by the state it
 * left behind. Controls: a rule made by hand must survive an unblock, Cloudflare
 * refusing must not read as success, and hostile input must never reach a
 * script. Addresses are documentation ranges only.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BRAND,
  F2B_NOTE_PREFIX,
  PERMANENT_NOTE_PREFIX,
  TOKEN_FILE,
  actionAddress,
  buildDayBan,
  buildPermanentBlock,
  buildUnblock,
  historyOf,
  isRepeatOffender,
  permanentNote,
  shq,
  type BanEvent,
} from "../lib/fail2ban-actions.ts";
import { fleetConfig } from "../fleet.config.ts";

const CONTROLS_ONLY = process.argv.includes("--controls");
let failed = 0;
let ran = 0;
function t(label: string, got: unknown, want: unknown) {
  ran++;
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : `\n          got  ${JSON.stringify(got)}\n          want ${JSON.stringify(want)}`}`);
}
function yes(label: string, cond: boolean, detail = "") {
  t(label + (cond || !detail ? "" : `  (${detail})`), cond, true);
}

const IP = "203.0.113.45";
const IP6 = "2001:db8::45";
const ZONE = { id: "0".repeat(30) + "a1", name: "example.com" };
const SITE = "example.com";
const JP = fleetConfig.server.jailPrefix;
const SJ = `${JP}-examplecom-abcd-s`;
const XJ = `${JP}-examplecom-abcd-x`;
const TOKEN = "test-token-value-0123456789";

// ── the stand-ins ───────────────────────────────────────────────────────────

const F2B = `#!/bin/bash
S="$STUB_STATE"; J="$S/jails"
echo "fail2ban-client $*" >> "$S/calls.log"
case "$1" in
status)
    if [ -z "\${2:-}" ]; then
        names=$(ls "$J" | paste -sd, - | sed 's/,/, /g')
        printf 'Status\\n|- Number of jail:\\t%s\\n\`- Jail list:\\t%s\\n' "$(ls "$J" | wc -l | tr -d ' ')" "$names"
    else
        [ -f "$J/$2" ] || { echo "Sorry but the jail '$2' does not exist"; exit 255; }
        printf 'Status for the jail: %s\\n\`- Actions\\n   \`- Banned IP list:\\t%s\\n' "$2" "$(tr '\\n' ' ' < "$J/$2")"
    fi ;;
unban)
    shift
    for ip in "$@"; do
        held=0
        for f in "$J"/*; do grep -x -F -q -- "$ip" "$f" && held=1; grep -v -x -F -- "$ip" "$f" > "$f.t"; mv "$f.t" "$f"; done
        # Like the real one: a jail's unban action runs only when that jail held the address.
        [ $held = 1 ] && python3 "$STUB_BIN/cfstate.py" f2b-unban "$ip"
    done ;;
set)
    [ "$3" = banip ] || exit 1
    [ -f "$J/$2" ] || exit 255
    grep -x -F -q -- "$4" "$S/allow" 2>/dev/null && { echo 0; exit 0; }
    grep -x -F -q -- "$4" "$J/$2" || echo "$4" >> "$J/$2"
    python3 "$STUB_BIN/cfstate.py" f2b-ban "$4" "$2"; echo 1 ;;
esac
`;

/** The server's own Cloudflare program, reduced to what matters here: one rule per address; unban deletes only a Fail2Ban-noted rule, and only when no jail holds the address. */
const CFSTATE = `import json, os, sys
S = os.environ["STUB_STATE"]; P = S + "/cf.json"; BRAND = os.environ["STUB_BRAND"]
rules = json.load(open(P))
act, ip = sys.argv[1], sys.argv[2]
open(S + "/calls.log", "a").write("cfstate %s %s\\n" % (act, ip))
held = any(ip in open(os.path.join(S, "jails", f)).read().split() for f in os.listdir(os.path.join(S, "jails")))
if act == "f2b-ban":
    if not any(r["configuration"]["value"] == ip for r in rules):
        rules.append({"id": os.urandom(16).hex(), "mode": "block", "configuration": {"target": "ip6" if ":" in ip else "ip", "value": ip}, "notes": BRAND + " Fail2Ban " + sys.argv[3], "scope": {"type": "zone"}})
elif act == "f2b-unban" and not held:
    rules = [r for r in rules if not (r["configuration"]["value"] == ip and r["notes"].startswith(BRAND + " Fail2Ban "))]
json.dump(rules, open(P, "w"))
`;

const CURL = `#!/usr/bin/env python3
import json, os, sys
S = os.environ["STUB_STATE"]
args = sys.argv[1:]
open(S + "/argv.log", "a").write(json.dumps(args) + "\\n")
hdr = sys.stdin.read()
def out(o): print(json.dumps(o)); sys.exit()
if os.environ.get("STUB_CF_FAIL"):
    out({"success": False, "errors": [{"code": 9109, "message": "Unauthorized to access requested resource"}]})
token = open(os.environ["STUB_TOKEN_PATH"]).read().strip()
if ("Authorization: Bearer " + token) not in hdr:
    out({"success": False, "errors": [{"code": 10000, "message": "Authentication error"}]})
method, url, data, get, q, i = "GET", None, None, False, [], 0
while i < len(args):
    a = args[i]
    if a == "-X": method = args[i + 1]; i += 2; continue
    if a in ("-H", "--max-time"): i += 2; continue
    if a == "--data": data = args[i + 1]; i += 2; continue
    if a == "--data-urlencode": q.append(args[i + 1]); i += 2; continue
    if a == "-G": get = True; i += 1; continue
    if a.startswith("-"): i += 1; continue
    url = a; i += 1
base = "https://api.cloudflare.com/client/v4/zones/"
if not url or not url.startswith(base): out({"success": False, "errors": [{"code": 7003, "message": "Could not route"}]})
parts = url[len(base):].split("/")
rid = parts[4] if len(parts) > 4 else None
P = S + "/cf.json"; rules = json.load(open(P))
def save(): json.dump(rules, open(P, "w"))
if get:
    params = dict(p.split("=", 1) for p in q)
    v = params.get("configuration.value")
    out({"success": True, "result": [r for r in rules if v is None or r["configuration"]["value"] == v]})
if method == "POST":
    d = json.loads(data)
    if any(r["configuration"]["value"] == d["configuration"]["value"] and r["scope"]["type"] == "zone" for r in rules):
        out({"success": False, "errors": [{"code": 10009, "message": "firewallaccessrules.api.duplicate_of_existing"}]})
    r = {"id": os.urandom(16).hex(), "mode": d["mode"], "configuration": d["configuration"], "notes": d.get("notes", ""), "scope": {"type": "zone"}}
    rules.append(r); save(); out({"success": True, "result": r})
if method == "PATCH":
    d = json.loads(data)
    for r in rules:
        if r["id"] == rid:
            r.update({k: d[k] for k in ("mode", "notes") if k in d}); save(); out({"success": True, "result": r})
    out({"success": False, "errors": [{"code": 10001, "message": "not found"}]})
if method == "DELETE":
    if os.environ.get("STUB_CF_DELETE_FAIL"): out({"success": False, "errors": [{"code": 10000, "message": "refused"}]})
    n = len(rules); rules = [r for r in rules if r["id"] != rid]; save(); out({"success": len(rules) < n, "result": {"id": rid}})
out({"success": False, "errors": [{"code": 0, "message": "unhandled"}]})
`;

const IPTABLES = `#!/bin/bash
[ "$1" = -S ] || exit 0
v6=0; case "$(basename "$0")" in ip6tables) v6=1 ;; esac
cat "$STUB_STATE"/jails/* 2>/dev/null | sort -u | while read -r ip; do
    case "$ip" in *:*) [ $v6 = 1 ] && echo "-A f2b-x -s $ip/128 -j REJECT" ;; *) [ $v6 = 0 ] && echo "-A f2b-x -s $ip/32 -j REJECT" ;; esac
done
`;

const UFW = `#!/bin/bash
S="$STUB_STATE"; R="$S/ufw.rules"; touch "$R"
echo "ufw $*" >> "$S/calls.log"
[ "\${1:-}" = --force ] && shift
case "$1" in
status)
    echo "Status: \${STUB_UFW_STATUS:-active}"; echo; echo "To                         Action      From"
    n=0
    while IFS='|' read -r a ip c; do n=$((n + 1))
        if [ "\${2:-}" = numbered ]; then echo "[ $n] Anywhere                   $a IN    $ip   # $c"; else echo "Anywhere                   $a       $ip   # $c"; fi
    done < "$R"
    echo "80,443/tcp                 ALLOW       Anywhere" ;;
prepend|insert)
    [ -n "\${STUB_UFW_NO_PREPEND:-}" ] && [ "$1" = prepend ] && { echo "ERROR: Invalid syntax"; exit 1; }
    [ "$1" = insert ] && shift
    shift; ip=""; c=""
    while [ $# -gt 0 ]; do case "$1" in from) ip="$2"; shift 2 ;; comment) c="$2"; shift 2 ;; *) shift ;; esac; done
    { echo "DENY|$ip|$c"; cat "$R"; } > "$R.t"; mv "$R.t" "$R" ;;
delete)
    shift; ip=""
    while [ $# -gt 0 ]; do case "$1" in from) ip="$2"; shift 2 ;; *) shift ;; esac; done
    awk -F'|' -v ip="$ip" 'done || $2 != ip { print; next } { done = 1 }' "$R" > "$R.t"; mv "$R.t" "$R" ;;
esac
`;

const NGINX = `#!/bin/bash
echo "nginx $*" >> "$STUB_STATE/calls.log"
[ "$1" = -t ] && exit "\${STUB_NGINX_T:-0}"
exit 0
`;
const GP = `#!/bin/bash
echo "gp $*" >> "$STUB_STATE/calls.log"
`;
const SUDO = `#!/bin/bash
exec "$@"
`;
const NOOP = `#!/bin/bash
exit 0
`;

// ── a world per run ─────────────────────────────────────────────────────────

const root = mkdtempSync(join(tmpdir(), "f2b-actions-"));
const bin = join(root, "bin");
mkdirSync(bin);
for (const [name, body] of Object.entries({
  "fail2ban-client": F2B,
  curl: CURL,
  iptables: IPTABLES,
  ip6tables: IPTABLES,
  ufw: UFW,
  nginx: NGINX,
  gp: GP,
  sudo: SUDO,
  sleep: NOOP,
})) {
  writeFileSync(join(bin, name), body);
  chmodSync(join(bin, name), 0o755);
}
writeFileSync(join(bin, "cfstate.py"), CFSTATE);

type Rule = { id: string; mode: string; configuration: { target: string; value: string }; notes: string; scope: { type: string } };
type World = {
  jails?: Record<string, string[]>;
  rules?: Rule[];
  ufw?: string[];
  nginx?: Record<string, string>;
  allow?: string[];
  token?: boolean;
  env?: Record<string, string>;
};
let worldN = 0;

function rule(value: string, mode: string, notes: string): Rule {
  return { id: (++worldN).toString(16).padStart(32, "0"), mode, configuration: { target: value.includes(":") ? "ip6" : "ip", value }, notes, scope: { type: "zone" } };
}

/** Runs a script body, or a whole paste (it writes itself to a temp file and runs through the stand-in sudo). */
function run(script: string, w: World) {
  const dir = join(root, `w${++worldN}`);
  const state = join(dir, "state");
  mkdirSync(join(state, "jails"), { recursive: true });
  for (const [j, ips] of Object.entries(w.jails ?? { [SJ]: [], [XJ]: [], "wordpress-soft": [] })) {
    writeFileSync(join(state, "jails", j), ips.map((x) => x + "\n").join(""));
  }
  writeFileSync(join(state, "cf.json"), JSON.stringify(w.rules ?? []));
  writeFileSync(join(state, "ufw.rules"), (w.ufw ?? []).map((ip) => `DENY|${ip}|by hand\n`).join(""));
  writeFileSync(join(state, "allow"), (w.allow ?? []).join("\n"));
  const fs = join(dir, "fs");
  const tokenPath = fs + TOKEN_FILE;
  mkdirSync(join(tokenPath, ".."), { recursive: true });
  if (w.token !== false) writeFileSync(tokenPath, TOKEN + "\n");
  mkdirSync(join(fs, "var/www", SITE, "nginx"), { recursive: true });
  mkdirSync(join(fs, "etc/nginx/extra.d"), { recursive: true });
  for (const [p, body] of Object.entries(w.nginx ?? {})) writeFileSync(fs + p, body);

  const moved = script.replaceAll("/etc/fail2ban/", `${fs}/etc/fail2ban/`).replaceAll("/var/www/", `${fs}/var/www/`).replaceAll("/etc/nginx/", `${fs}/etc/nginx/`);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    STUB_STATE: state,
    STUB_BRAND: BRAND,
    STUB_BIN: bin,
    STUB_TOKEN_PATH: tokenPath,
    HOME: dir,
    ...(w.env ?? {}),
  };
  const res = spawnSync("bash", ["-c", moved], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const out = res.stdout + res.stderr;
  const result = out.split("\n").filter((l) => l.startsWith("RESULT:"));
  const read = (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : "");
  return {
    out,
    status: res.status,
    result: result.join(" | "),
    resultLines: result.length,
    rules: JSON.parse(read(join(state, "cf.json")) || "[]") as Rule[],
    ufw: read(join(state, "ufw.rules")).split("\n").filter(Boolean),
    jails: Object.fromEntries(
      (w.jails ? Object.keys(w.jails) : [SJ, XJ, "wordpress-soft"]).map((j) => [j, read(join(state, "jails", j)).split("\n").filter(Boolean)]),
    ),
    argv: read(join(state, "argv.log")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[]),
    calls: read(join(state, "calls.log")),
    file: (p: string) => read(fs + p),
    fileExists: (p: string) => existsSync(fs + p),
  };
}

const siteNginx = `/var/www/${SITE}/nginx/ip-blocks-main-context.conf`;
const serverNginx = `/etc/nginx/extra.d/ip-blocks-main-context.conf`;
const today = new Date("2026-12-02T21:00:00Z");

try {
  if (!CONTROLS_ONLY) {
    console.log("\nvalidation and quoting");
    t("a plain address passes", actionAddress(" 203.0.113.45 ").ok, true);
    t("IPv6 passes", actionAddress(IP6).ok, true);
    t("a range is refused", actionAddress("203.0.113.0/24").ok, false);
    t("shq quotes a quote", shq("it's"), `'it'\\''s'`);
    t("the permanent note starts with its prefix", permanentNote("xmlrpc 'abuse'", today), `${PERMANENT_NOTE_PREFIX} 2026-12-02: xmlrpc abuse`);
    t("a permanent note can never look like a Fail2Ban note", permanentNote("", today).startsWith(F2B_NOTE_PREFIX), false);

    for (const [label, build] of [
      ["unblock", () => buildUnblock({ ip: IP, zone: ZONE, site: SITE })],
      ["unblock v6, no zone", () => buildUnblock({ ip: IP6 })],
      ["day ban", () => buildDayBan({ ip: IP, jail: XJ, zone: ZONE })],
      ["permanent, every layer", () => buildPermanentBlock({ ip: IP, layers: ["cloudflare", "ufw", "nginx"], zone: ZONE, site: SITE, reason: "x", today })],
    ] as const) {
      const s = build().script;
      const syn = spawnSync("bash", ["-n"], { input: s, encoding: "utf8" });
      t(`${label}: the pasted script parses`, syn.status, 0);
      t(`${label}: the token never appears in the script`, s.includes(TOKEN), false);
    }

    console.log("\nunblock");
    {
      const s = buildUnblock({ ip: IP, zone: ZONE, site: SITE }).script;
      const r = run(s, { jails: { [SJ]: [IP], "wordpress-soft": [IP], [XJ]: [] }, rules: [rule(IP, "block", `${F2B_NOTE_PREFIX}${SJ}`)] });
      t("every jail lets go", Object.values(r.jails).flat(), []);
      t("Fail2Ban's Cloudflare rule is gone", r.rules.length, 0);
      t("one RESULT line, and it says unblocked", r.result, `RESULT: ${IP} is not blocked on this server or at Cloudflare for ${ZONE.name}.`);
      yes("every curl call is IPv4", r.argv.length > 0 && r.argv.every((a) => a.includes("-4")), JSON.stringify(r.argv));
      yes("the token is never in curl's arguments", r.argv.every((a) => !a.join(" ").includes(TOKEN)));
      yes("the wrapped paste (temp file, sudo bash) runs", r.calls.includes("fail2ban-client unban"));
    }
    {
      const s = buildUnblock({ ip: IP, zone: ZONE, site: SITE }).body;
      const r = run(s, {
        rules: [rule(IP, "block", `${PERMANENT_NOTE_PREFIX} 2026-11-01: spam`)],
        ufw: [IP, "198.51.100.7"],
        nginx: { [siteNginx]: `# header\ndeny ${IP};  # x\ndeny 198.51.100.7;\n`, [serverNginx]: `deny ${IP};\n` },
      });
      t("the permanent Cloudflare rule is deleted", r.rules.length, 0);
      t("its UFW deny is deleted, another address's stays", r.ufw, ["DENY|198.51.100.7|by hand"]);
      t("its nginx lines are deleted from both files, others stay", [r.file(siteNginx), r.file(serverNginx)], ["# header\ndeny 198.51.100.7;\n", ""]);
      yes("nginx was tested and reloaded", r.calls.includes("nginx -t") && r.calls.includes("gp ngx reload"));
      t("RESULT says unblocked", r.result.startsWith(`RESULT: ${IP} is not blocked`), true);
    }
    {
      const s = buildUnblock({ ip: IP, zone: ZONE, site: SITE }).body;
      const r = run(s, { rules: [rule(IP, "block", `${F2B_NOTE_PREFIX}${XJ}`)] });
      t("a leftover Fail2Ban rule no jail holds is deleted by the script itself", r.rules.length, 0);
      yes("(the server's action never ran, so it was the script)", !r.calls.includes("cfstate"), r.calls);
    }
    {
      const s = buildUnblock({ ip: IP, zone: ZONE, site: SITE }).body;
      const r = run(s, { rules: [rule(IP, "whitelist", "office, by hand")] });
      t("an Allow rule made by hand is kept", r.rules.map((x) => x.mode), ["whitelist"]);
      t("and is not a problem", r.result.startsWith(`RESULT: ${IP} is not blocked`), true);
    }
    {
      const s = buildUnblock({ ip: IP6 }).body;
      const r = run(s, { jails: { [SJ]: [IP6], [XJ]: [IP6] } });
      t("IPv6 with no zone: every jail lets go", Object.values(r.jails).flat(), []);
      t("and RESULT leaves Cloudflare out", r.result, `RESULT: ${IP6} is not blocked on this server.`);
      t("Cloudflare is not called without a zone", r.argv.length, 0);
    }
    {
      const s = buildUnblock({ ip: IP, zone: ZONE, site: SITE }).body;
      const r = run(s, { nginx: { [siteNginx]: `deny ${IP};\n` }, env: { STUB_NGINX_T: "1" } });
      t("nginx -t failing puts the file back", r.file(siteNginx), `deny ${IP};\n`);
      t("and RESULT says not fully unblocked", r.result.startsWith("RESULT: NOT fully unblocked"), true);
    }

    {
      const s = buildUnblock({ ip: IP, zone: ZONE, site: SITE, parts: ["cloudflare"] }).body;
      const r = run(s, { jails: { [SJ]: [IP] }, rules: [rule(IP, "block", `${PERMANENT_NOTE_PREFIX} x`)], ufw: [IP] });
      t("Cloudflare only: the permanent rule is deleted", r.rules.length, 0);
      t("and the jail and the UFW deny are left alone", [r.jails[SJ], r.ufw.length], [[IP], 1]);
      t("RESULT names what was lifted", r.result, `RESULT: lifted for ${IP} (cloudflare only).`);
    }
    {
      const s = buildUnblock({ ip: IP, zone: ZONE, parts: ["cloudflare"] }).body;
      const r = run(s, { jails: { [SJ]: [IP] }, rules: [rule(IP, "block", `${F2B_NOTE_PREFIX}${SJ}`)] });
      t("Cloudflare only: a rule a jail still holds is kept", r.rules.length, 1);
    }

    console.log("\nblock for a day");
    {
      const s = buildDayBan({ ip: IP, jail: XJ, zone: ZONE }).script;
      const r = run(s, {});
      t("the 24-hour jail holds it", r.jails[XJ], [IP]);
      t("the jail's action made a Fail2Ban rule", r.rules.map((x) => x.notes), [`${F2B_NOTE_PREFIX}${XJ}`]);
      t("RESULT says blocked for 24 hours", r.result, `RESULT: ${IP} is blocked for 24 hours, at Cloudflare for ${ZONE.name} and on this server.`);
    }
    {
      const r = run(buildDayBan({ ip: IP, jail: `${JP}-gone-0000-x`, zone: ZONE }).body, {});
      t("a jail that is not running: RESULT says not blocked", r.result, `RESULT: NOT blocked: the jail ${JP}-gone-0000-x is not running on this server.`);
    }
    {
      const r = run(buildDayBan({ ip: IP, jail: XJ, zone: ZONE }).body, { allow: [IP] });
      t("an allowlisted address: RESULT says check", r.result.startsWith("RESULT: check this:"), true);
    }

    console.log("\nblock permanently");
    {
      const s = buildPermanentBlock({ ip: IP, layers: ["cloudflare"], zone: ZONE, reason: "card testing", today }).script;
      const r = run(s, {});
      t("no rule yet: one permanent rule is made", r.rules.map((x) => [x.mode, x.notes]), [["block", `${PERMANENT_NOTE_PREFIX} 2026-12-02: card testing`]]);
      t("RESULT says permanently blocked", r.result, `RESULT: ${IP} is permanently blocked (Cloudflare for ${ZONE.name}).`);
    }
    {
      const s = buildPermanentBlock({ ip: IP, layers: ["cloudflare"], zone: ZONE, today }).body;
      const r = run(s, { jails: { [SJ]: [IP] }, rules: [rule(IP, "block", `${F2B_NOTE_PREFIX}${SJ}`)] });
      t("Fail2Ban's rule is re-noted, not duplicated", r.rules.map((x) => x.notes), [`${PERMANENT_NOTE_PREFIX} 2026-12-02`]);
      // Then the jail lets go: the server's program must leave the permanent rule alone.
      const after = run(`fail2ban-client unban ${IP}`, { jails: { [SJ]: [IP] }, rules: r.rules });
      yes("when the jail later lets go (its Cloudflare action ran)", after.calls.includes(`cfstate f2b-unban ${IP}`), after.calls);
      t("the permanent rule stays", after.rules.length, 1);
      const control = run(`fail2ban-client unban ${IP}`, { jails: { [SJ]: [IP] }, rules: [rule(IP, "block", `${F2B_NOTE_PREFIX}${SJ}`)] });
      t("while a plain Fail2Ban rule is removed by the same action (control)", control.rules.length, 0);
    }
    {
      const s = buildPermanentBlock({ ip: IP, layers: ["cloudflare"], zone: ZONE, today }).body;
      const r = run(s, { rules: [rule(IP, "block", "by hand")] });
      t("a block rule made by hand is left as it is", r.rules.map((x) => x.notes), ["by hand"]);
      t("and counts as blocked", r.result.startsWith(`RESULT: ${IP} is permanently blocked`), true);
    }
    {
      const s = buildPermanentBlock({ ip: IP6, layers: ["ufw"], today }).body;
      const r = run(s, {});
      t("UFW: an IPv6 address is denied at the top", r.ufw, [`DENY|${IP6}|${PERMANENT_NOTE_PREFIX} 2026-12-02`]);
      yes("with prepend", r.calls.includes(`ufw prepend deny from ${IP6} to any`));
      t("RESULT says permanently blocked (UFW)", r.result, `RESULT: ${IP6} is permanently blocked (UFW).`);
    }
    {
      const r = run(buildPermanentBlock({ ip: IP, layers: ["ufw"], today }).body, { env: { STUB_UFW_NO_PREPEND: "1" } });
      t("an old UFW without prepend falls back to insert 1", r.ufw.length, 1);
    }
    {
      const r = run(buildPermanentBlock({ ip: IP, layers: ["ufw"], today }).body, { env: { STUB_UFW_STATUS: "inactive" } });
      t("an inactive UFW is reported", r.result.includes("UFW is not active"), true);
    }
    {
      const s = buildPermanentBlock({ ip: IP, layers: ["nginx"], site: SITE, reason: "scraper", today }).body;
      const r = run(s, {});
      yes("nginx: the site's include is made with the deny line", r.file(siteNginx).includes(`deny ${IP};  # ${PERMANENT_NOTE_PREFIX} 2026-12-02: scraper`), r.file(siteNginx));
      yes("and nginx was tested and reloaded", r.calls.includes("nginx -t") && r.calls.includes("gp ngx reload"));
      const again = run(buildUnblock({ ip: IP, zone: ZONE, site: SITE }).body, { nginx: { [siteNginx]: r.file(siteNginx) } });
      yes("and Unblock takes the line back out", !again.file(siteNginx).includes(`deny ${IP};`), again.file(siteNginx));
    }
    {
      const s = buildPermanentBlock({ ip: IP, layers: ["nginx"], site: SITE, today }).body;
      const r = run(s, { env: { STUB_NGINX_T: "1" } });
      t("nginx -t failing removes the new file", r.fileExists(siteNginx), false);
      t("and RESULT says not fully blocked", r.result.startsWith("RESULT: NOT fully blocked"), true);
    }

    console.log("\nhistory");
    const ev = (server_id: number, site: string | null, jail: string, at: string): BanEvent => ({ server_id, site, jail, ip: IP, event: "ban", at });
    const h = historyOf(IP, [
      ev(1, SITE, SJ, "2026-12-01T10:00:00Z"),
      ev(1, null, "wordpress-soft", "2026-12-01T10:00:00Z"),
      ev(1, SITE, SJ, "2026-12-01T12:00:00Z"),
      ev(2, "other.example.net", "x", "2026-12-02T09:00:00Z"),
      { ...ev(1, SITE, SJ, "2026-12-02T09:30:00Z"), event: "unban" },
      { ...ev(1, SITE, SJ, "2026-12-02T09:30:00Z"), ip: "198.51.100.7" },
    ]);
    t("a site's jail and GridPane's on one log line count once", h.bans, 3);
    t("sites and servers", [h.sites, h.servers], [[SITE, "other.example.net"], [1, 2]]);
    t("three bans make a repeat offender", isRepeatOffender(h), true);
    t("two do not", isRepeatOffender({ ...h, bans: 2 }), false);
  }

  console.log("\ncontrols (each must catch what it exists to catch)");
  {
    const s = buildUnblock({ ip: IP, zone: ZONE, site: SITE }).body;
    const r = run(s, { rules: [rule(IP, "block", "blocked by hand, 2026-10-01")] });
    t("a block rule made by hand survives an unblock", r.rules.map((x) => x.notes), ["blocked by hand, 2026-10-01"]);
    yes("and RESULT says NOT fully unblocked, naming it", r.result.startsWith("RESULT: NOT fully unblocked") && r.result.includes("made by hand"), r.result);
  }
  {
    const s = buildUnblock({ ip: IP, zone: ZONE, site: SITE }).body;
    const r = run(s, { env: { STUB_CF_FAIL: "1" } });
    yes("Cloudflare refusing is never read as unblocked", r.result.startsWith("RESULT: NOT fully unblocked") && r.out.includes("9109"), r.out);
  }
  {
    const s = buildUnblock({ ip: IP, zone: ZONE, site: SITE }).body;
    const r = run(s, { rules: [rule(IP, "block", `${PERMANENT_NOTE_PREFIX} x`)], env: { STUB_CF_DELETE_FAIL: "1" } });
    yes("a delete Cloudflare refuses is reported", r.result.startsWith("RESULT: NOT fully unblocked") && r.rules.length === 1, r.result);
  }
  {
    const s = buildUnblock({ ip: IP, zone: ZONE, site: SITE }).body;
    const r = run(s, { token: false });
    yes("no token file: Cloudflare is reported unchecked", r.result.includes("Cloudflare not checked") && r.out.includes("no token file"), r.out);
  }
  {
    const s = buildPermanentBlock({ ip: IP, layers: ["cloudflare"], zone: ZONE, today }).body;
    const r = run(s, { env: { STUB_CF_FAIL: "1" } });
    yes("a permanent block Cloudflare refuses is reported", r.result.startsWith("RESULT: NOT fully blocked"), r.result);
  }
  {
    const s = buildPermanentBlock({ ip: IP, layers: ["cloudflare"], zone: ZONE, today }).body;
    const r = run(s, { rules: [rule(IP, "whitelist", "office")] });
    yes("an Allow rule made by hand is not changed into a block", r.rules[0].mode === "whitelist" && r.result.startsWith("RESULT: NOT fully blocked"), r.result);
  }
  {
    // The stand-in must be able to fail: a token that does not match is refused.
    const s = buildPermanentBlock({ ip: IP, layers: ["cloudflare"], zone: ZONE, today }).body.replace(`cat "$TOKEN_FILE"`, `echo wrong-token`);
    const r = run(s, {});
    yes("the fake Cloudflare refuses a wrong token (so its successes mean something)", r.rules.length === 0 && r.result.startsWith("RESULT: NOT fully blocked"), r.result);
  }
  for (const bad of ["203.0.113.45; reboot", "$(reboot)", "203.0.113.0/24", "", "203.0.113.256", "x' || '"]) {
    let threw = false;
    try {
      buildUnblock({ ip: bad });
    } catch {
      threw = true;
    }
    t(`refused address: ${JSON.stringify(bad)}`, threw, true);
  }
  for (const [label, fn] of [
    ["jail with a semicolon", () => buildDayBan({ ip: IP, jail: "x; reboot" })],
    ["zone that is not 32 hex", () => buildUnblock({ ip: IP, zone: { id: "abc", name: "example.com" } })],
    ["zone name with a quote", () => buildUnblock({ ip: IP, zone: { id: ZONE.id, name: "example.com'; reboot" } })],
    ["site with a path", () => buildUnblock({ ip: IP, site: "../../etc" })],
    ["permanent with no layer", () => buildPermanentBlock({ ip: IP, layers: [], today })],
    ["Cloudflare with no zone", () => buildPermanentBlock({ ip: IP, layers: ["cloudflare"], today })],
  ] as const) {
    let threw = false;
    try {
      fn();
    } catch {
      threw = true;
    }
    t(`refused: ${label}`, threw, true);
  }
  {
    const s = buildPermanentBlock({ ip: IP, layers: ["cloudflare", "ufw", "nginx"], zone: ZONE, site: SITE, reason: `a'b"c\\d$(reboot)\`x\``, today }).body;
    const r = run(s, {});
    yes("a hostile reason reaches the server as text, never runs", !r.calls.includes("reboot") || r.calls.split("\n").every((l) => !l.startsWith("reboot")), r.calls);
    t("and everything is still blocked", r.result.startsWith(`RESULT: ${IP} is permanently blocked`), true);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(`\n${ran - failed}/${ran} passed`);
if (failed) process.exit(1);
