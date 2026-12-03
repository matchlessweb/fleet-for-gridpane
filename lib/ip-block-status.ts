// What a block ledger row (ip_blocks) amounts to right now.
//
// The ledger records what someone chose on a Fleet screen; it never proves the
// rule is in place. Proof comes from a read-back:
//   - UFW and nginx: the server agent's firewall report (every few minutes).
//   - Cloudflare: the daily WAF refresh, which reads each zone's IP Access Rules
//     into cloudflare_zones.ip_rules (null until that column has been read).
// One function decides the wording so the site, server, Fail2Ban and Firewall
// pages never disagree about the same row.

/** One IP Access Rule as the daily Cloudflare read stores it (never its note). */
export type CloudflareIpRule = { ip: string; mode: string; kind?: string; scope?: string };

/** The daily read of one zone's IP Access Rules. rules null = not read. */
export type CloudflareRead = {
  zone: string;
  /** When the WAF run that produced this read was generated. */
  readAt: string | null;
  rules: CloudflareIpRule[] | null;
};

export type BlockState = "in-force" | "waiting" | "missing" | "recorded";

export type BlockStatus = {
  state: BlockState;
  tone: "ok" | "warn" | "neutral";
  label: string;
};

/** The few words a phone row has room for beside an address. */
export function shortLabel(status: BlockStatus): string {
  if (status.state === "in-force") return "In force";
  if (status.state === "waiting") return "Awaiting read";
  return status.label;
}

type LedgerRow = {
  ip: string;
  layer: string;
  created_at: string;
  applied_at: string | null;
};

/** Addresses compare without case or a single-host suffix (/32, /128). */
export function normalIp(ip: string): string {
  return ip.trim().toLowerCase().replace(/\/(32|128)$/, "");
}

/** Cloudflare block rules for an address, as a set of normalised addresses. */
export function cloudflareBlocked(read: CloudflareRead | null | undefined): Set<string> | null {
  if (!read || !read.rules) return null;
  return new Set(read.rules.filter((r) => r.mode === "block").map((r) => normalIp(r.ip)));
}

/** Parse the jsonb column defensively: an unexpected shape reads as "not read". */
export function readIpRules(value: unknown): CloudflareIpRule[] | null {
  if (!Array.isArray(value)) return null;
  const out: CloudflareIpRule[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const { ip, mode, kind, scope } = item as Record<string, unknown>;
    if (typeof ip !== "string" || typeof mode !== "string") continue;
    out.push({
      ip,
      mode,
      kind: typeof kind === "string" ? kind : undefined,
      scope: typeof scope === "string" ? scope : undefined,
    });
  }
  return out;
}

export function shortDay(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/**
 * The status of one ledger row.
 *
 * serverIps: what the server agent reports for this row's target (UFW denies for a
 * server row, the site's nginx denies for a site row), or null when no report exists.
 * cloudflare: the zone's daily read, for a Cloudflare row.
 */
export function blockStatus(
  row: LedgerRow,
  { serverIps, cloudflare }: { serverIps?: Set<string> | null; cloudflare?: CloudflareRead | null },
): BlockStatus {
  const ip = normalIp(row.ip);
  const since = (fallback: string) => (row.applied_at ? `In force since ${shortDay(row.applied_at)}` : fallback);

  if (row.layer === "cloudflare") {
    if (!cloudflare) return { state: "recorded", tone: "warn", label: "Recorded only" };
    const blocked = cloudflareBlocked(cloudflare);
    if (!blocked) return { state: "recorded", tone: "neutral", label: "Not read yet" };
    if (blocked.has(ip)) return { state: "in-force", tone: "ok", label: since("At Cloudflare") };
    // Recorded after the last daily read: the read has not had a chance to see it.
    if (!cloudflare.readAt || new Date(row.created_at) > new Date(cloudflare.readAt)) {
      return { state: "waiting", tone: "neutral", label: "Awaiting daily read" };
    }
    return { state: "missing", tone: "warn", label: "Not at Cloudflare" };
  }

  if (serverIps && serverIps.has(ip)) return { state: "in-force", tone: "ok", label: since("On the server") };
  return { state: "recorded", tone: "warn", label: "Recorded only" };
}
