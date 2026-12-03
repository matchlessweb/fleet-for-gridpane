/**
 * Fail2Ban actions on one address: unblock it, block it for a day, block it
 * for good. Every function returns a script for the operator to paste into an
 * SSH session on the server; nothing here talks to a server or to Cloudflare.
 *
 * WHY THESE ARE SERVER COMMANDS, CLOUDFLARE INCLUDED. Each server already holds
 * a Cloudflare token for its own sites' zones (Zone:Read + Firewall
 * Services:Edit, locked to the server's IPv4), in a root-only file, for the
 * Fail2Ban action. The scripts reuse it there, so no token ever reaches this
 * app or the operator's screen (decided 2026-12-02).
 *
 * THE RULES THESE SCRIPTS KEEP:
 *   - Cloudflare keeps ONE IP Access Rule per address per zone. Fail2Ban's rules
 *     carry the note "<Brand> Fail2Ban <jail>" and the server's program deletes
 *     only those, when the last jail lets go. A permanent block carries
 *     "<Brand> permanent block", so Fail2Ban never removes it; when a Fail2Ban
 *     rule is already there, making it permanent rewrites that rule's note
 *     instead of creating a second rule (Cloudflare would refuse one).
 *   - A rule somebody made by hand is never changed or deleted. It is reported.
 *   - The token goes to curl on stdin, never on a command line (other users on
 *     the server can read those), and every call is IPv4 (the token is locked
 *     to the server's IPv4 address).
 *   - Each script is written to a temporary file and run with `sudo bash`: an
 *     `exit` ends that bash, never the operator's SSH session, and no command
 *     inside it can read the rest of the script from stdin.
 *   - Each script ends with ONE line starting "RESULT:", read back from the
 *     server, never assumed.
 *
 * Inputs are validated here and again quoted for the shell: an address, a jail
 * name, a zone id and a site name each have a strict pattern, and free text
 * (the reason) is reduced by sanitizeComment.
 *
 * No React: scripts/test-fail2ban-actions.ts runs these scripts under bash
 * against stand-in commands and proves each branch.
 */

import { fleetConfig } from "../fleet.config.ts";
import { sanitizeComment, validateIp } from "./ip-blocking.ts";

// ── names shared with the server scripts ────────────────────────────────────

/** The prefix with a capital first letter: FLEET_BRAND in scripts/lib-fleet-names.sh. */
export const BRAND = fleetConfig.server.prefix.charAt(0).toUpperCase() + fleetConfig.server.prefix.slice(1);

/** The note on every rule the server's Fail2Ban action makes, followed by the jail's name. */
export const F2B_NOTE_PREFIX = `${BRAND} Fail2Ban `;

/** The note on a permanent block made by these scripts. Never starts like F2B_NOTE_PREFIX. */
export const PERMANENT_NOTE_PREFIX = `${BRAND} permanent block`;

/** Where the server keeps its Cloudflare token (scripts/fleet-fail2ban-apply.remote.sh). */
export const TOKEN_FILE = `/etc/fail2ban/${fleetConfig.server.prefix}-cloudflare.token`;

/** The update-safe nginx includes lib/ip-blocking.ts writes deny lines into. */
export function nginxDenyFiles(site: string | null): string[] {
  const files = ["/etc/nginx/extra.d/ip-blocks-context.conf"];
  if (site) files.unshift(`/var/www/${site}/nginx/ip-blocks-context.conf`);
  return files;
}

// ── validation ──────────────────────────────────────────────────────────────

export type ActionAddress =
  | { ok: true; ip: string; family: "ipv4" | "ipv6"; warning: string | null }
  | { ok: false; error: string };

/** One address, no range: Fail2Ban bans single addresses and so do these actions. */
export function actionAddress(input: string): ActionAddress {
  const v = validateIp(input);
  if (!v.ok || !v.family) return { ok: false, error: v.error ?? "Enter an address." };
  if (v.isCidr) return { ok: false, error: "One address, not a range. Use Block an IP address for a range." };
  if (!/^[0-9a-f.:]{3,45}$/.test(v.normalized)) return { ok: false, error: "Not a recognizable IPv4 or IPv6 address." };
  return { ok: true, ip: v.normalized, family: v.family, warning: v.warning };
}

const ZONE_RE = /^[0-9a-f]{32}$/;
const JAIL_RE = /^[A-Za-z0-9_-]{1,40}$/;
const SITE_RE = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;

export type ZoneTarget = { id: string; name: string };

function checkZone(zone: ZoneTarget | null | undefined): ZoneTarget | null {
  if (!zone) return null;
  if (!ZONE_RE.test(zone.id)) throw new Error(`Not a Cloudflare zone id: ${zone.id}`);
  if (!SITE_RE.test(zone.name)) throw new Error(`Not a zone name: ${zone.name}`);
  return zone;
}

function checkSite(site: string | null | undefined): string | null {
  if (!site) return null;
  const s = site.trim().toLowerCase();
  if (!SITE_RE.test(s)) throw new Error(`Not a site name: ${site}`);
  return s;
}

function addressOrThrow(ip: string): { ip: string; family: "ipv4" | "ipv6" } {
  const a = actionAddress(ip);
  if (!a.ok) throw new Error(a.error);
  return a;
}

/** A value as one single-quoted shell word. */
export function shq(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** The note a permanent block carries: the prefix, the day, and the reason if one was given. */
export function permanentNote(reason: string | undefined, today: Date): string {
  const day = today.toISOString().slice(0, 10);
  const why = sanitizeComment(reason);
  return `${PERMANENT_NOTE_PREFIX} ${day}${why ? `: ${why}` : ""}`.slice(0, 120);
}

// ── shared shell ────────────────────────────────────────────────────────────

const DELIM = "FLEET_F2B_ACTION";

/**
 * The opening of every script: the inputs as shell variables, and the helpers.
 * Nothing reads the environment: the self-test moves the server paths into a
 * scratch folder by rewriting them, so the script a server runs has no test hook.
 */
function preamble(o: { ip: string; family: "ipv4" | "ipv6"; zone: ZoneTarget | null; site: string | null }): string[] {
  return [
    `IP=${shq(o.ip)}`,
    `CF_TARGET=${o.family === "ipv6" ? "ip6" : "ip"}`,
    `IPT=${o.family === "ipv6" ? "ip6tables" : "iptables"}`,
    `ZONE=${shq(o.zone?.id ?? "")}`,
    `ZONE_NAME=${shq(o.zone?.name ?? "")}`,
    `SITE=${shq(o.site ?? "")}`,
    `TOKEN_FILE=${shq(TOKEN_FILE)}`,
    `F2B_NOTE=${shq(F2B_NOTE_PREFIX)}`,
    `PERM_NOTE=${shq(PERMANENT_NOTE_PREFIX)}`,
    `API="https://api.cloudflare.com/client/v4/zones/$ZONE/firewall/access_rules/rules"`,
    `TAB=$(printf '\\t')`,
    `PROBLEMS=""`,
    `problem() { PROBLEMS="\${PROBLEMS:+$PROBLEMS; }$1"; }`,
    ``,
    `# Every jail on this server that holds the address now, space-separated.`,
    `jails_holding() {`,
    `    fail2ban-client status 2>/dev/null | sed -n 's/.*Jail list:[[:space:]]*//p' | tr ',' '\\n' \\`,
    `        | while read -r j; do`,
    `            [ -n "$j" ] || continue`,
    `            fail2ban-client status "$j" 2>/dev/null | grep -F -w -q -- "$IP" && printf '%s ' "$j"`,
    `        done`,
    `}`,
    ``,
    `# Cloudflare, with the server's own token. The token goes to curl on stdin as a`,
    `# header, never on a command line. IPv4 only: the token is locked to this server's IPv4.`,
    `cf() {`,
    `    printf 'Authorization: Bearer %s\\n' "$(cat "$TOKEN_FILE")" \\`,
    `        | curl -4 -s --max-time 15 -H @- -H "Content-Type: application/json" "$@"`,
    `}`,
    ``,
    `# This zone's own rules for exactly this address, one "id<TAB>mode<TAB>note" line`,
    `# each, or one line "FAILED<TAB><why>".`,
    `cf_rules() {`,
    `    cf -G "$API" --data-urlencode "configuration.value=$IP" --data-urlencode "per_page=50" | python3 -c '`,
    `import ipaddress, json, sys`,
    `try:`,
    `    d = json.load(sys.stdin)`,
    `except Exception:`,
    `    print("FAILED\\tno answer from Cloudflare"); sys.exit()`,
    `if not d.get("success"):`,
    `    e = (d.get("errors") or [{}])[0]`,
    `    print("FAILED\\tCloudflare said %s %s" % (e.get("code", ""), e.get("message", ""))); sys.exit()`,
    `def same(a, b):`,
    `    try: return ipaddress.ip_address(a) == ipaddress.ip_address(b)`,
    `    except ValueError: return a == b`,
    `for x in d.get("result") or []:`,
    `    c = x.get("configuration") or {}`,
    `    if (x.get("scope") or {}).get("type") == "zone" and same(str(c.get("value")), sys.argv[1]):`,
    `        note = " ".join((x.get("notes") or "").split())`,
    `        print("%s\\t%s\\t%s" % (x.get("id", ""), x.get("mode", ""), note))`,
    `' "$IP"`,
    `}`,
    ``,
    `# True when Cloudflare answered success.`,
    `cf_ok() { python3 -c 'import json,sys`,
    `try: sys.exit(0 if json.load(sys.stdin).get("success") else 1)`,
    `except Exception: sys.exit(1)'; }`,
    ``,
    `cf_ready() {`,
    `    [ -n "$ZONE" ] || return 1`,
    `    if [ ! -s "$TOKEN_FILE" ]; then echo "  cannot reach Cloudflare: no token file at $TOKEN_FILE"; return 1; fi`,
    `}`,
    ``,
    `local_rules() { "$IPT" -S 2>/dev/null | grep -F -w -c -- "$IP"; }`,
  ];
}

/**
 * The script as one paste: written to a private temporary file, run, removed.
 * Not `bash -s <<EOF`, where any command inside that reads stdin would swallow
 * the rest of the script, and not `bash -c "$(cat <<EOF ...)"`, which older
 * bash misparses when the body holds a `)`. The quoted delimiter keeps every
 * `$` literal, and an `exit` ends that bash, not the SSH session.
 */
function wrap(title: string[], body: string[]): string {
  return [
    ...title.map((l) => `# ${l}`),
    `f=$(mktemp) && cat > "$f" <<'${DELIM}'`,
    ...body,
    DELIM,
    `sudo bash "$f"; rm -f "$f"`,
  ].join("\n");
}

// ── unblock ─────────────────────────────────────────────────────────────────

export type UnblockPart = "fail2ban" | "cloudflare" | "ufw" | "nginx";
export const ALL_UNBLOCK_PARTS: UnblockPart[] = ["fail2ban", "cloudflare", "ufw", "nginx"];

export type UnblockInput = {
  ip: string;
  /** The site's Cloudflare zone, when the site is proxied and its zone is known. */
  zone?: ZoneTarget | null;
  /** The site folder, for its nginx include. */
  site?: string | null;
  /**
   * What to lift. Every part by default: "unblock" means the address can reach
   * the site again. One part alone is for closing one ledger entry.
   */
  parts?: UnblockPart[];
};

/**
 * Lift the blocks on the address on this server: every Fail2Ban jail (each
 * site's and GridPane's), then Fleet's own permanent blocks if any (the
 * Cloudflare rule, a UFW deny, nginx deny lines). A Cloudflare rule made by
 * hand is reported and left alone.
 */
export function buildUnblock(input: UnblockInput): { body: string; script: string } {
  const { ip, family } = addressOrThrow(input.ip);
  const zone = checkZone(input.zone);
  const site = checkSite(input.site);
  const parts = new Set<UnblockPart>(input.parts?.length ? input.parts : ALL_UNBLOCK_PARTS);
  const nginxFiles = nginxDenyFiles(site);
  const all = parts.size === ALL_UNBLOCK_PARTS.length;

  const body = [...preamble({ ip, family, zone, site })];

  if (parts.has("fail2ban")) {
    body.push(
      ``,
      `echo "== Fail2Ban"`,
      `before=$(jails_holding)`,
      `echo "  held by: \${before:-no jail}"`,
      `fail2ban-client unban "$IP" > /dev/null 2>&1`,
      `# Each jail's unban action runs in the background; the last one to let go`,
      `# deletes the Cloudflare rule Fail2Ban made.`,
      `[ -n "$before" ] && sleep 5`,
      `after=$(jails_holding)`,
      `if [ -n "$after" ]; then echo "  STILL held by: $after"; problem "Fail2Ban still holds it in $after"; else echo "  released by every jail"; fi`,
      `n=$(local_rules); echo "  local firewall rules naming it: \${n:-0}"`,
      `[ "\${n:-0}" -gt 0 ] && problem "$n local firewall rule(s) still name it"`,
    );
  }

  if (parts.has("cloudflare") && zone) {
    // Without the Fail2Ban part, a Fail2Ban rule belongs to a jail that still
    // holds the address: it is reported, and ends with that ban.
    const f2bRule = parts.has("fail2ban")
      ? [
          `                "$PERM_NOTE"*|"$F2B_NOTE"*)`,
          `                    # Fleet's own rule: the permanent block, or a Fail2Ban rule no jail here holds any more.`,
        ]
      : [
          `                "$F2B_NOTE"*) echo "  Fail2Ban's rule $id ($note) stays: it ends with that ban" ;;`,
          `                "$PERM_NOTE"*)`,
        ];
    body.push(
      ``,
      `echo "== Cloudflare ($ZONE_NAME)"`,
      `if cf_ready; then`,
      `    rules=$(cf_rules)`,
      `    case "$rules" in`,
      `    FAILED*) echo "  could not read the rules: \${rules#FAILED$TAB}"; problem "Cloudflare not checked" ;;`,
      `    "") echo "  no rule for this address" ;;`,
      `    *)`,
      `        while IFS="$TAB" read -r id mode note; do`,
      `            [ -n "$id" ] || continue`,
      `            case "$note" in`,
      ...f2bRule.map((l) => l.slice(4)),
      `                if cf -X DELETE "$API/$id" | cf_ok; then echo "  deleted rule $id ($note)"`,
      `                else echo "  could not delete rule $id ($note)"; problem "Cloudflare rule $id not deleted"; fi ;;`,
      `            *)`,
      `                if [ "$mode" = whitelist ]; then echo "  an Allow rule made by hand lets it through ($note)"`,
      `                else echo "  a rule made by hand still applies: $mode ($note). Not touched."; problem "a Cloudflare rule made by hand ($mode) still applies: remove it in the dashboard if that is wanted"; fi ;;`,
      `            esac`,
      `        done <<RULES`,
      `$rules`,
      `RULES`,
      `        ;;`,
      `    esac`,
      `else`,
      `    problem "Cloudflare not checked"`,
      `fi`,
    );
  }

  if (parts.has("ufw")) {
    body.push(
      ``,
      `if command -v ufw > /dev/null 2>&1; then`,
      `    echo "== UFW"`,
      `    removed=0`,
      `    while ufw status 2>/dev/null | grep -F -w -- "$IP" | grep -q DENY && [ "$removed" -lt 5 ]; do`,
      `        ufw --force delete deny from "$IP" to any > /dev/null 2>&1 || break`,
      `        removed=$((removed + 1))`,
      `    done`,
      `    [ "$removed" -gt 0 ] && echo "  removed $removed deny rule(s)"`,
      `    left=$(ufw status 2>/dev/null | grep -F -w -- "$IP" | grep DENY)`,
      `    if [ -n "$left" ]; then echo "  a UFW rule still denies it:"; printf '    %s\\n' "$left"; problem "a UFW rule still denies it"; else echo "  no deny rule for this address"; fi`,
      `fi`,
    );
  }

  if (parts.has("nginx")) {
    body.push(
      ``,
      `echo "== nginx"`,
      `changed=""`,
      `for f in ${nginxFiles.map(shq).join(" ")}; do`,
      `    [ -f "$f" ] || continue`,
      `    if grep -F -q -- "deny $IP;" "$f"; then`,
      `        cp -p "$f" "$f.bak-unblock"`,
      `        grep -v -F -- "deny $IP;" "$f.bak-unblock" > "$f"`,
      `        changed="$changed $f"; echo "  removed its deny line from $f"`,
      `    fi`,
      `done`,
      `if [ -n "$changed" ]; then`,
      `    if nginx -t > /dev/null 2>&1; then gp ngx reload > /dev/null 2>&1 || nginx -s reload; echo "  nginx reloaded"`,
      `    else`,
      `        for f in $changed; do mv "$f.bak-unblock" "$f"; done`,
      `        echo "  nginx -t failed after the edit, so the files were put back"; problem "nginx deny line not removed"`,
      `    fi`,
      `    for f in $changed; do rm -f "$f.bak-unblock"; done`,
      `else echo "  no deny line for this address"; fi`,
    );
  }

  const what = all ? "" : ` (${Array.from(parts).join(", ")} only)`;
  body.push(
    ``,
    all
      ? `if [ -z "$PROBLEMS" ]; then echo "RESULT: $IP is not blocked on this server\${ZONE_NAME:+ or at Cloudflare for $ZONE_NAME}."`
      : `if [ -z "$PROBLEMS" ]; then echo "RESULT: lifted for $IP${what}."`,
    `else echo "RESULT: NOT fully unblocked: $PROBLEMS."; fi`,
  );

  const script = wrap(
    [
      `Unblock ${ip}${what} on this server${zone && parts.has("cloudflare") ? ` and at Cloudflare for ${zone.name}` : ""}.`,
      `Paste into an SSH session on the server. It ends with one RESULT line.`,
    ],
    body,
  );
  return { body: body.join("\n"), script };
}

// ── block for a day ─────────────────────────────────────────────────────────

export type DayBanInput = {
  ip: string;
  /** The site's 24-hour jail (<jailPrefix>-<site>-<hex>-x). */
  jail: string;
  zone?: ZoneTarget | null;
};

/**
 * Put the address in the site's 24-hour jail by hand. The jail's own actions
 * run: the Cloudflare rule in the site's zone and the local firewall rule.
 * It ends by itself after 24 hours, like any Fail2Ban ban.
 */
export function buildDayBan(input: DayBanInput): { body: string; script: string } {
  const { ip, family } = addressOrThrow(input.ip);
  if (!JAIL_RE.test(input.jail)) throw new Error(`Not a jail name: ${input.jail}`);
  const zone = checkZone(input.zone);

  const body = [
    ...preamble({ ip, family, zone, site: null }),
    `JAIL=${shq(input.jail)}`,
    ``,
    `echo "== Fail2Ban"`,
    `if ! fail2ban-client status "$JAIL" > /dev/null 2>&1; then`,
    `    echo "RESULT: NOT blocked: the jail $JAIL is not running on this server."; exit 1`,
    `fi`,
    `fail2ban-client set "$JAIL" banip "$IP" > /dev/null 2>&1`,
    `sleep 5`,
    `if fail2ban-client status "$JAIL" 2>/dev/null | grep -F -w -q -- "$IP"; then echo "  $JAIL holds it for 24 hours"`,
    `else echo "  $JAIL does not list it (an allowlisted address is never banned)"; problem "$JAIL did not take it"; fi`,
    `n=$(local_rules); echo "  local firewall rules naming it: \${n:-0}"`,
    ``,
    `if [ -n "$ZONE" ]; then`,
    `    echo "== Cloudflare ($ZONE_NAME)"`,
    `    if cf_ready; then`,
    `        rules=$(cf_rules)`,
    `        case "$rules" in`,
    `        FAILED*) echo "  could not read the rules: \${rules#FAILED$TAB}"; problem "Cloudflare not checked" ;;`,
    `        "") echo "  no rule for this address"; problem "no Cloudflare rule was made" ;;`,
    `        *) printf '%s\\n' "$rules" | while IFS="$TAB" read -r id mode note; do echo "  $mode rule $id ($note)"; done`,
    `           printf '%s\\n' "$rules" | cut -f2 | grep -q -v whitelist || problem "only an Allow rule is there" ;;`,
    `        esac`,
    `    else`,
    `        problem "Cloudflare not checked"`,
    `    fi`,
    `fi`,
    ``,
    `if [ -z "$PROBLEMS" ]; then echo "RESULT: $IP is blocked for 24 hours\${ZONE_NAME:+, at Cloudflare for $ZONE_NAME and} on this server."`,
    `else echo "RESULT: check this: $PROBLEMS."; fi`,
  ];

  const script = wrap(
    [`Block ${ip} for 24 hours in ${input.jail}.`, `Paste into an SSH session on the server. It ends with one RESULT line.`],
    body,
  );
  return { body: body.join("\n"), script };
}

// ── block permanently ───────────────────────────────────────────────────────

export type PermanentLayer = "cloudflare" | "ufw" | "nginx";

export type PermanentInput = {
  ip: string;
  layers: PermanentLayer[];
  zone?: ZoneTarget | null;
  site?: string | null;
  reason?: string;
  today: Date;
};

/**
 * A block that does not expire, at the layers asked for:
 *   cloudflare — an IP Access Rule in the site's zone, noted as permanent
 *   ufw        — a deny at the top of the server's firewall, every port
 *   nginx      — a deny line in the site's update-safe include
 */
export function buildPermanentBlock(input: PermanentInput): { body: string; script: string } {
  const { ip, family } = addressOrThrow(input.ip);
  const zone = checkZone(input.zone);
  const site = checkSite(input.site);
  const layers = Array.from(new Set(input.layers));
  if (layers.length === 0) throw new Error("Choose at least one layer.");
  if (layers.includes("cloudflare") && !zone) throw new Error("A Cloudflare block needs the site's zone.");
  if (layers.includes("nginx") && !site) throw new Error("An nginx block needs the site.");
  const note = permanentNote(input.reason, input.today);
  const nginxFile = site ? nginxDenyFiles(site)[0] : "";

  const body = [...preamble({ ip, family, zone, site }), `NOTE=${shq(note)}`];

  if (layers.includes("cloudflare")) {
    body.push(
      ``,
      `echo "== Cloudflare ($ZONE_NAME)"`,
      `if cf_ready; then`,
      `    rules=$(cf_rules)`,
      `    case "$rules" in`,
      `    FAILED*) echo "  could not read the rules: \${rules#FAILED$TAB}"; problem "no Cloudflare block" ;;`,
      `    "")`,
      `        # No rule yet: make one.`,
      `        data=$(python3 -c 'import json,sys; print(json.dumps({"mode":"block","configuration":{"target":sys.argv[1],"value":sys.argv[2]},"notes":sys.argv[3]}))' "$CF_TARGET" "$IP" "$NOTE")`,
      `        if cf -X POST "$API" --data "$data" | cf_ok; then echo "  made a permanent block rule"; else problem "Cloudflare refused the new rule"; fi ;;`,
      `    *)`,
      `        while IFS="$TAB" read -r id mode note; do`,
      `            [ -n "$id" ] || continue`,
      `            case "$note" in`,
      `            "$PERM_NOTE"*) echo "  already permanent: rule $id ($note)" ;;`,
      `            "$F2B_NOTE"*)`,
      `                # Cloudflare keeps one rule per address per zone. Re-noting Fail2Ban's rule makes it`,
      `                # permanent: the server's unban deletes only rules noted "$F2B_NOTE...".`,
      `                data=$(python3 -c 'import json,sys; print(json.dumps({"mode":"block","notes":sys.argv[1]}))' "$NOTE")`,
      `                if cf -X PATCH "$API/$id" --data "$data" | cf_ok; then echo "  Fail2Ban's rule $id is now permanent"; else problem "Cloudflare refused to change rule $id"; fi ;;`,
      `            *)`,
      `                if [ "$mode" = whitelist ]; then echo "  an Allow rule made by hand is in the way ($note). Not changed."; problem "an Allow rule made by hand lets it through at Cloudflare"`,
      `                else echo "  a rule made by hand already applies: $mode ($note). Left as it is."; fi ;;`,
      `            esac`,
      `        done <<RULES`,
      `$rules`,
      `RULES`,
      `        ;;`,
      `    esac`,
      `    # Read back.`,
      `    rules=$(cf_rules)`,
      `    if printf '%s\\n' "$rules" | cut -f3 | grep -F -q -- "$PERM_NOTE"; then echo "  confirmed: a permanent block rule is in place"`,
      `    elif printf '%s\\n' "$rules" | cut -f2 | grep -q -x -E 'block|challenge|js_challenge|managed_challenge'; then echo "  confirmed: a rule made by hand blocks it"`,
      `    else problem "no Cloudflare block rule after the change"; fi`,
      `else`,
      `    problem "no Cloudflare block"`,
      `fi`,
    );
  }

  if (layers.includes("ufw")) {
    body.push(
      ``,
      `echo "== UFW (every port, every site on this server)"`,
      `if ! command -v ufw > /dev/null 2>&1; then problem "UFW is not installed"`,
      `elif ufw status 2>/dev/null | grep -F -w -- "$IP" | grep -q DENY; then echo "  already denied"`,
      `else`,
      `    # prepend puts it above GridPane's 80/443 allows (UFW matches top-down) and, unlike`,
      `    # insert 1, works for an IPv6 address too.`,
      `    UFW_NOTE=$(printf '%s' "$NOTE" | cut -c1-60)`,
      `    ufw prepend deny from "$IP" to any comment "$UFW_NOTE" > /dev/null 2>&1 || ufw insert 1 deny from "$IP" to any comment "$UFW_NOTE" > /dev/null 2>&1`,
      `fi`,
      `if command -v ufw > /dev/null 2>&1; then`,
      `    ufw status 2>/dev/null | grep -q "Status: active" || problem "UFW is not active, so its rules do nothing"`,
      `    if ufw status 2>/dev/null | grep -F -w -- "$IP" | grep -q DENY; then echo "  confirmed: $(ufw status numbered 2>/dev/null | grep -F -w -- "$IP" | head -n 2 | tr -s ' ' | tr '\\n' ' ')"`,
      `    else problem "no UFW deny rule after the change"; fi`,
      `fi`,
    );
  }

  if (layers.includes("nginx")) {
    body.push(
      ``,
      `echo "== nginx ($SITE)"`,
      `F=${shq(nginxFile)}`,
      `if [ ! -d "$(dirname "$F")" ]; then problem "no nginx folder for $SITE on this server"`,
      `elif [ -f "$F" ] && grep -F -q -- "deny $IP;" "$F"; then echo "  already denied in $F"`,
      `else`,
      `    [ -f "$F" ] && cp -p "$F" "$F.bak-block"`,
      `    if [ ! -f "$F" ]; then`,
      `        printf '%s\\n' "# Managed by ${sanitizeComment(fleetConfig.name)}: IP blocks." "# Applies to $SITE only. Update-safe include: GridPane stack updates will not overwrite it." "" > "$F"`,
      `    fi`,
      `    printf 'deny %s;  # %s\\n' "$IP" "$NOTE" >> "$F"`,
      `    if nginx -t > /dev/null 2>&1; then gp ngx reload > /dev/null 2>&1 || nginx -s reload; echo "  added to $F and reloaded"`,
      `    else`,
      `        if [ -f "$F.bak-block" ]; then mv "$F.bak-block" "$F"; else rm -f "$F"; fi`,
      `        problem "nginx -t failed, so the file was put back"`,
      `    fi`,
      `    rm -f "$F.bak-block"`,
      `fi`,
    );
  }

  const where = layers
    .map((l) => (l === "cloudflare" ? `Cloudflare for ${zone!.name}` : l === "ufw" ? "UFW" : `nginx for ${site}`))
    .join(", ");
  body.push(
    ``,
    `if [ -z "$PROBLEMS" ]; then echo "RESULT: $IP is permanently blocked (${where})."`,
    `else echo "RESULT: NOT fully blocked: $PROBLEMS."; fi`,
  );

  const script = wrap(
    [
      `Block ${ip} permanently: ${where}.`,
      `Fail2Ban never removes these. Unblock ${ip} in Fleet to lift them.`,
      `Paste into an SSH session on the server. It ends with one RESULT line.`,
    ],
    body,
  );
  return { body: body.join("\n"), script };
}

// ── history ─────────────────────────────────────────────────────────────────

export type BanEvent = { server_id: number; site: string | null; jail: string; ip: string; event: string; at: string };

/** Bans of three or more in this window make an address a repeat offender. */
export const REPEAT_DAYS = 30;
export const REPEAT_BANS = 3;

export type History = {
  bans: number;
  sites: string[];
  servers: number[];
  last: string | null;
};

/**
 * What the fleet's ban log says about one address. A jail-pair ban (a site's
 * jail and GridPane's own, from the same log line) is one ban, not two: bans
 * on the same server within a minute of each other are counted once.
 */
export function historyOf(ip: string, events: readonly BanEvent[]): History {
  const mine = events
    .filter((e) => e.event === "ban" && e.ip === ip)
    .sort((a, b) => a.at.localeCompare(b.at));
  let bans = 0;
  const lastAt = new Map<number, number>();
  for (const e of mine) {
    const t = new Date(e.at).getTime();
    const prev = lastAt.get(e.server_id);
    if (prev === undefined || t - prev > 60_000) bans++;
    lastAt.set(e.server_id, t);
  }
  return {
    bans,
    sites: Array.from(new Set(mine.map((e) => e.site).filter((s): s is string => !!s))).sort(),
    servers: Array.from(new Set(mine.map((e) => e.server_id))).sort((a, b) => a - b),
    last: mine.length ? mine[mine.length - 1].at : null,
  };
}

export function isRepeatOffender(h: History): boolean {
  return h.bans >= REPEAT_BANS;
}
