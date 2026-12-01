/**
 * Which stored servers a sync may remove, and removing them.
 *
 * A server leaves Fleet when GridPane no longer has it. One missing from a list is
 * not proof: the list may be cut short, or come from another account. So a server
 * is removed only when both of GridPane's lists (servers and sites) are complete by
 * GridPane's own count, the server is not in the first, no site in the second is on
 * it, and no site Fleet stores is on it (deleting a server deletes its sites'
 * records with it). Anything less is kept, and the sync says why.
 *
 * There is no limit on how many may go at once: retiring most of a fleet after a
 * move is ordinary, and a limit would refuse it on every later sync as well.
 *
 * Imported by the app (as "@/lib/server-retire") and by scripts run with
 * node --experimental-strip-types, so it uses no path aliases and nothing
 * TypeScript-only at run time.
 */

/** One of GridPane's lists: what came back, and how many GridPane says there are (null when it does not say). */
export type Listed<T> = { items: T[]; total: number | null } | null;

export type RetirePlan = {
  /** Stored servers that may be removed. */
  retire: number[];
  /** Stored servers GridPane does not list that are kept, each with why. */
  kept: { id: number; why: string }[];
  /** Why none may be removed, when that is decided for all of them at once. */
  blocked: string | null;
};

/** Supabase's default for rows in one answer. */
export const STORED_ROWS_LIMIT = 1000;

type HasId = { id: number | string };
type OnServer = HasId & { server_id?: unknown; server?: unknown };

/** The server a listed site is on, or null when GridPane's answer does not say. */
export function siteServer(site: OnServer): number | null {
  const n = Number(site.server_id ?? (site.server as { id?: unknown } | null | undefined)?.id ?? NaN);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** The same ids once each, as many as GridPane says there are. */
export function listIsComplete(list: Listed<HasId>): boolean {
  if (!list || list.items.length !== list.total) return false;
  return new Set(list.items.map((i) => Number(i.id))).size === list.total;
}

/** The count GridPane gives with a page of a list, wherever it puts it. */
export function listTotal(json: unknown): number | null {
  const j = json as { meta?: { total?: unknown }; total?: unknown; data?: { total?: unknown } } | null;
  const raw = j?.meta?.total ?? j?.total ?? j?.data?.total;
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  return typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : null;
}

export function planRetirement(input: {
  storedServers: number[];
  servers: Listed<HasId>;
  sites: Listed<OnServer>;
  /** The server of every stored site on a candidate, read after the site list was saved. */
  storedSiteServers: number[];
}): RetirePlan {
  const none = (blocked: string | null): RetirePlan => ({ retire: [], kept: [], blocked });
  const { servers, sites } = input;
  if (!servers || servers.items.length === 0) return none("GridPane's server list came back empty or could not be read.");
  const listed = new Set(servers.items.map((s) => Number(s.id)));
  const gone = input.storedServers.filter((id) => !listed.has(id));
  if (gone.length === 0) return none(null);
  if (!listIsComplete(servers)) return none("GridPane's server list is not complete by its own count.");
  if (!sites || sites.items.length === 0) return none("GridPane's site list came back empty or could not be read.");
  if (!listIsComplete(sites)) return none("GridPane's site list is not complete by its own count.");
  if (gone.length === input.storedServers.length) {
    return none("GridPane lists none of the stored servers. Check that the GridPane token belongs to this account.");
  }

  const count = (ids: number[], id: number) => ids.filter((s) => s === id).length;
  const listedSiteServers: number[] = [];
  for (const site of sites.items) {
    const on = siteServer(site);
    if (on === null) return none(`GridPane's answer does not say which server site ${site.id} is on.`);
    listedSiteServers.push(on);
  }
  // The database answers with at most this many rows: at the limit, there may be more.
  if (input.storedSiteServers.length >= STORED_ROWS_LIMIT) return none("There are too many stored sites on servers GridPane no longer lists to check each one.");
  const plan = none(null);
  for (const id of gone) {
    const upstream = count(listedSiteServers, id);
    const stored = count(input.storedSiteServers, id);
    if (upstream > 0) plan.kept.push({ id, why: `GridPane still lists ${upstream} site(s) on it` });
    else if (stored > 0) plan.kept.push({ id, why: `Fleet still stores ${stored} site(s) on it` });
    else plan.retire.push(id);
  }
  return plan;
}

/** The sentence a sync reports for servers it did not remove, or null when there is nothing to say. */
export function refusal(plan: RetirePlan, names: Map<number, string>): string | null {
  if (plan.blocked) return `No server was removed. ${plan.blocked}`;
  if (plan.kept.length === 0) return null;
  const each = plan.kept.map((k) => `${names.get(k.id) ?? k.id} (${k.why})`).join(", ");
  return `Kept ${plan.kept.length} server(s) GridPane no longer lists: ${each}.`;
}

/**
 * Tables that hold a server's rows and are not linked to the servers table, so
 * removing the server leaves them behind. Every other table with a server_id is
 * linked and goes with it (npm run serverretire:test checks both against the schema).
 * The agent's token comes first: without it the agent can report nothing more.
 */
export const UNLINKED_TABLES = [
  "server_agent_secrets",
  "fail2ban_events",
  "ip_allowlist",
  "php_opcache_state",
  "server_fail2ban_state",
  "server_hardware",
  "server_opcache_state",
  "server_waf_state",
  "site_fail2ban_state",
  "site_waf_state",
] as const;

type Done = PromiseLike<{ error: { message: string } | null }>;
export type RetireDb = { from(table: string): { delete(): { in(column: string, ids: number[]): Done } } };

/** How many database calls retireServers makes when nothing fails. */
export const RETIRE_CALLS = UNLINKED_TABLES.length + 1;

/**
 * Removes the servers and every row of theirs. The server's own record goes last:
 * when an earlier step fails it is still there, so the next sync finishes the job.
 */
export async function retireServers(db: RetireDb, ids: number[]): Promise<string | null> {
  if (ids.length === 0) return null;
  for (const table of UNLINKED_TABLES) {
    const { error } = await db.from(table).delete().in("server_id", ids);
    if (error) return `${table}: ${error.message}`;
  }
  const { error } = await db.from("servers").delete().in("id", ids);
  return error ? `servers: ${error.message}` : null;
}
