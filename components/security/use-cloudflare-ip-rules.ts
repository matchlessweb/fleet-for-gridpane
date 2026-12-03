"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { zoneNameForHost } from "@/lib/cloudflare-waf";
import { readIpRules, type CloudflareRead } from "@/lib/ip-block-status";

/**
 * cloudflare_zones.ip_rules and ip_rules_read_at come from migration
 * 20261203000000_cloudflare_ip_rules.sql, after the generated baseline types, so
 * they are typed here rather than in lib/database.types.ts.
 */
type ZoneRow = { name: string; ip_rules?: unknown; ip_rules_read_at?: string | null };

/**
 * The daily Cloudflare read of every zone's IP Access Rules, and a lookup from a
 * site's address to its zone's read. Before the migration is applied every zone
 * reads as "not read", never as empty.
 */
export function useCloudflareIpRules(enabled = true) {
  const supabase = useMemo(() => createClient(), []);
  const [zones, setZones] = useState<ZoneRow[] | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    (async () => {
      const full = await supabase.from("cloudflare_zones").select("name,ip_rules,ip_rules_read_at" as "name");
      // The columns may not be applied yet: fall back to the names alone.
      const res = full.error ? await supabase.from("cloudflare_zones").select("name") : full;
      if (cancelled) return;
      setZones(((res.data ?? []) as unknown as ZoneRow[]).filter((z) => typeof z.name === "string"));
    })();
    return () => {
      cancelled = true;
    };
  }, [supabase, enabled]);

  const readFor = useCallback(
    (host: string | null | undefined): CloudflareRead | null => {
      if (!host || !zones) return null;
      const name = zoneNameForHost(host, zones.map((z) => z.name));
      const zone = name ? zones.find((z) => z.name.toLowerCase() === name) : undefined;
      if (!zone) return null;
      return { zone: zone.name, readAt: zone.ip_rules_read_at ?? null, rules: readIpRules(zone.ip_rules) };
    },
    [zones],
  );

  return { ready: zones !== null, readFor };
}
