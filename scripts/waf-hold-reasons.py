#!/usr/bin/env python3
"""Say why the zones in a held WAF run changed, from Cloudflare's audit log.

    python3 scripts/waf-hold-reasons.py <refresh-outcome.json>

scripts/waf-refresh.sh runs this when the ingest holds a run. It reads the file
the ingest left (its "held" list: one zone that is gone, or lost every rule, per
entry), asks the audit log of each zone's account what happened to it since the
inventory on screen was written, and adds a "why" to each entry of the file:

    deleted        the zone was deleted, with when and whether a user or
                   Cloudflare did it
    rules_changed  its custom rules were changed, the same
    none_logged    the log was read and has neither
    account_gone   the token can no longer see that account
    unreadable     the log could not be read

It reads only, with the same read-only token as the inventory (which needs to be
able to read account audit logs for this; without that the answer is
"unreadable" and nothing else changes). The audit log also holds the email and
the IP address of whoever made a change: neither is written, printed or kept.

Exit 0 when the file was updated or there was nothing to explain; 1 when the file
could not be read or written.
"""
import datetime, importlib.util, json, os, sys, urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
PER_PAGE = 1000
RULES_PHASE = "http_request_firewall_custom"


def inventory():
    """scripts/waf-inventory.py, for the one place that finds the token and asks Cloudflare."""
    spec = importlib.util.spec_from_file_location("waf_inventory", os.path.join(HERE, "waf-inventory.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def since_text(iso):
    """The time the inventory on screen was written, as the API takes it, an hour early.
    Unknown: 30 days back."""
    utc = datetime.timezone.utc
    try:
        t = datetime.datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
        if t.tzinfo is None: t = t.replace(tzinfo=utc)
        t -= datetime.timedelta(hours=1)
    except ValueError:
        t = datetime.datetime.now(utc) - datetime.timedelta(days=30)
    return t.astimezone(utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def accounts(get):
    """{account name: [ids]} for every account the token sees, or None if that could not be read."""
    out = {}
    for page in range(1, 101):
        d = get("/accounts?per_page=50&page=%d" % page)
        got = d.get("result")
        if not d.get("success") or not isinstance(got, list): return None
        for a in got: out.setdefault(a.get("name"), []).append(a["id"])
        if len(got) < 50: return out
    return None


def who(entry):
    """'user', 'cloudflare' or None. Only the kind of actor: never an email or an address."""
    kind = str((entry.get("actor") or {}).get("type") or "").lower()
    return "user" if kind == "user" else "cloudflare" if kind in ("cloudflare", "system") else None


def matches(entry, h):
    kind = str((entry.get("resource") or {}).get("type") or "")
    action = entry.get("action") or {}
    meta = entry.get("metadata") or {}
    if action.get("result") is False: return False
    named = meta.get("zone_name") == h["zone"]
    if h["kind"] == "gone":
        same = bool(h.get("zone_id")) and (entry.get("resource") or {}).get("id") == h["zone_id"]
        return kind == "zone" and action.get("type") == "delete" and (same or named)
    return kind == "rulesets" and named and meta.get("phase") == RULES_PHASE


def why(get, h, accts, since):
    if accts is None: return {"code": "unreadable"}
    ids = accts.get(h.get("account")) or []
    if not ids: return {"code": "account_gone"}
    found, unread = [], False
    for acct in ids:
        d = get("/accounts/%s/audit_logs?since=%s&per_page=%d&zone.name=%s"
                % (acct, since, PER_PAGE, urllib.parse.quote(h["zone"])))
        got = d.get("result")
        if not d.get("success") or not isinstance(got, list):
            unread = True; continue
        hits = [e for e in got if isinstance(e, dict) and matches(e, h)]
        found += hits
        if not hits and len(got) >= PER_PAGE: unread = True   # more than one page, and not on this one
    if found:
        last = max(found, key=lambda e: str(e.get("when") or ""))
        return {"code": "deleted" if h["kind"] == "gone" else "rules_changed",
                "at": last.get("when"), "by": who(last)}
    return {"code": "unreadable"} if unread else {"code": "none_logged"}


def main():
    if len(sys.argv) != 2:
        print(__doc__.strip().split("\n\n")[1].strip(), file=sys.stderr); return 1
    path = sys.argv[1]
    try:
        with open(path) as f: outcome = json.load(f)
    except (OSError, ValueError) as e:
        print("cannot read %s (%s)" % (path, e.__class__.__name__), file=sys.stderr); return 1
    held = outcome.get("held") or []
    if not held: return 0
    get = None
    try:
        inv = inventory()
        inv.api_base()
        tok = inv.cf_token()
        get = lambda p: inv.fetch(tok, p, tries=2)
        accts = accounts(get)
    except SystemExit as e:
        print(str(e).split("\n")[0], file=sys.stderr); accts = None
    since = since_text(outcome.get("since"))
    for h in held:
        try: h["why"] = why(get, h, accts, since)
        except Exception as e:      # an answer in a shape nobody has seen: say so, and go on
            print("the audit log's answer for %s could not be used (%s)" % (h.get("zone"), e.__class__.__name__), file=sys.stderr)
            h["why"] = {"code": "unreadable"}
        print("  why  %-36s %s%s%s" % (h.get("zone"), h["why"]["code"],
              ", " + h["why"]["at"] if h["why"].get("at") else "",
              ", by " + h["why"]["by"] if h["why"].get("by") else ""))
    try:
        with open(path, "w") as f: json.dump(outcome, f, indent=1)
    except OSError as e:
        print("cannot write %s (%s)" % (path, e.__class__.__name__), file=sys.stderr); return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
