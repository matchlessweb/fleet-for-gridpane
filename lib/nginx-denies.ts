// What the server agent reports as nginx `deny` lines, read one way everywhere.
//
// server_firewall_state.nginx_denies is jsonb written by scripts/telemetry-agent.sh
// from the configuration nginx actually loads (`nginx -T`):
//   { "<site url>": ["192.0.2.10", ...], "*": ["198.51.100.7", ...] }
// A site key holds denies from that site's own files; "*" holds denies from a
// server-wide include, which block the address on every site on the server.
// An unexpected shape reads as no denies, and a non-string entry is dropped:
// these lists are shown as what the agent found, so they must never invent one.

import type { Json } from "@/lib/database.types";

/** The key for denies that apply to every site on the server. Never a site URL. */
export const SERVER_WIDE = "*";

export function readNginxDenies(value: Json | null | undefined): Record<string, string[]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string[]> = {};
  for (const [key, addrs] of Object.entries(value)) {
    if (Array.isArray(addrs)) out[key] = addrs.filter((a): a is string => typeof a === "string");
  }
  return out;
}

/**
 * Every address nginx refuses for one site: the site's own denies plus the
 * server-wide ones. With no site, only the server-wide ones.
 */
export function deniedFor(value: Json | null | undefined, siteUrl?: string | null): string[] {
  const all = readNginxDenies(value);
  return [...(siteUrl ? all[siteUrl] ?? [] : []), ...(all[SERVER_WIDE] ?? [])];
}
