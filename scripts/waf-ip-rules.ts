/**
 * Each zone's Cloudflare IP Access Rules, from ip-rules.json: the file
 * scripts/waf-inventory.py writes beside report.json in every run
 * (ip_rules_file there). scripts/ingest-waf-report.ts stores them in
 * cloudflare_zones.ip_rules / ip_rules_read_at, so the app can say whether a
 * Cloudflare block it recorded is really in place.
 *
 * Kept apart from report.json on purpose: the report holds no address, and a
 * ban coming or going must not make a new WAF run every day.
 *
 * Read strictly. Every rule must carry exactly ip, mode, kind and scope, so a
 * note (free text that can hold an email address) can never ride along into the
 * database, even from a generator other than ours. A file that fails the check
 * is not stored at all, and the WAF report is loaded as usual.
 */

export type IpRuleKind = "permanent" | "fail2ban" | "other";
export type IpRule = { ip: string; mode: string | null; kind: IpRuleKind; scope: string | null };
export type IpRulesFile = {
  read_at: string;
  zones: Record<string, { zone_id: string; ip_rules: IpRule[] | null }>;
};

/** The migration that adds the columns; named in the log when they are missing. */
export const IP_RULES_MIGRATION = "supabase/migrations/20261203000000_cloudflare_ip_rules.sql";

const KINDS: IpRuleKind[] = ["permanent", "fail2ban", "other"];
const ADDRESS = /^[0-9A-Fa-f:.]{2,45}(\/\d{1,3})?$/;
const WORD = /^[a-z_]{1,30}$/;
const ZONE_ID = /^[0-9a-f]{32}$/;
const READ_AT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const sameKeys = (o: Record<string, unknown>, keys: string[]) =>
  Object.keys(o).length === keys.length && keys.every((k) => k in o);

/** The file, or the first thing wrong with it (never quoting a value from it). */
export function parseIpRules(text: string): { file: IpRulesFile } | { problem: string } {
  let d: unknown;
  try {
    d = JSON.parse(text);
  } catch {
    return { problem: "ip-rules.json is not valid JSON" };
  }
  if (!isObject(d) || !sameKeys(d, ["read_at", "zones"])) return { problem: "ip-rules.json must hold read_at and zones, and nothing else" };
  if (typeof d.read_at !== "string" || !READ_AT.test(d.read_at) || Number.isNaN(Date.parse(d.read_at))) {
    return { problem: "read_at is not a UTC time" };
  }
  if (!isObject(d.zones)) return { problem: "zones is not an object" };
  for (const [name, z] of Object.entries(d.zones)) {
    if (!isObject(z) || !sameKeys(z, ["zone_id", "ip_rules"])) return { problem: `${name}: a zone must hold zone_id and ip_rules, and nothing else` };
    if (typeof z.zone_id !== "string" || !ZONE_ID.test(z.zone_id)) return { problem: `${name}: zone_id is not a Cloudflare zone id` };
    if (z.ip_rules === null) continue;
    if (!Array.isArray(z.ip_rules)) return { problem: `${name}: ip_rules is neither a list nor null` };
    for (const [i, r] of z.ip_rules.entries()) {
      const at = `${name}: rule ${i + 1}`;
      if (!isObject(r) || !sameKeys(r, ["ip", "mode", "kind", "scope"])) return { problem: `${at} must hold ip, mode, kind and scope, and nothing else` };
      if (typeof r.ip !== "string" || !ADDRESS.test(r.ip)) return { problem: `${at}: ip is not an address or range` };
      if (r.mode !== null && (typeof r.mode !== "string" || !WORD.test(r.mode))) return { problem: `${at}: mode is not a Cloudflare mode` };
      if (!KINDS.includes(r.kind as IpRuleKind)) return { problem: `${at}: kind is not one of ${KINDS.join(", ")}` };
      if (r.scope !== null && (typeof r.scope !== "string" || !WORD.test(r.scope))) return { problem: `${at}: scope is not a Cloudflare scope` };
    }
  }
  return { file: d as IpRulesFile };
}

/** One line for the log: how many rules, on how many zones, and how many could not be read. */
export function ipRulesSummary(file: IpRulesFile): string {
  const zones = Object.values(file.zones);
  const unread = zones.filter((z) => z.ip_rules === null).length;
  const rules = zones.reduce((n, z) => n + (z.ip_rules?.length ?? 0), 0);
  return `${rules} on ${zones.length - unread} zones${unread ? `, ${unread} not readable at Cloudflare` : ""}, read ${file.read_at}`;
}

type UpdateClient = {
  from: (table: string) => {
    update: (values: Record<string, unknown>) => {
      eq: (column: string, value: string) => PromiseLike<{ error: { code?: string; message: string } | null }>;
    };
  };
};

/** The database has no ip_rules column yet: the migration has not been applied. */
export function missingColumn(error: { code?: string; message: string }): boolean {
  return error.code === "PGRST204" || error.code === "42703" || (/ip_rules/.test(error.message) && /column/i.test(error.message));
}

/**
 * Writes each zone's rules onto its row, for the zones the report just loaded.
 * Never throws and never fails the ingest: these rules answer "is this block in
 * place", not "is this zone protected", and the WAF report is already loaded.
 */
export async function storeIpRules(
  client: UpdateClient,
  file: IpRulesFile,
  zoneIds: Set<string>,
): Promise<{ stored: number; missing: boolean; failed: string[] }> {
  let stored = 0;
  const failed: string[] = [];
  for (const [name, z] of Object.entries(file.zones).sort(([a], [b]) => a.localeCompare(b))) {
    if (!zoneIds.has(z.zone_id)) continue;
    const { error } = await client
      .from("cloudflare_zones")
      .update({ ip_rules: z.ip_rules, ip_rules_read_at: file.read_at })
      .eq("zone_id", z.zone_id);
    if (!error) {
      stored++;
      continue;
    }
    if (missingColumn(error)) return { stored, missing: true, failed };
    failed.push(name);
  }
  return { stored, missing: false, failed };
}
