"use client";

import { useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { blockStatus, normalIp, type BlockStatus } from "@/lib/ip-block-status";
import { useCloudflareIpRules } from "@/components/security/use-cloudflare-ip-rules";
import type { Database, Json } from "@/lib/database.types";

type BlockRow = Database["public"]["Tables"]["ip_blocks"]["Row"];

export type LedgerEntry = { row: BlockRow; status: BlockStatus };

/** Fired after a screen records or closes ledger rows, so every list on the page reloads. */
export const LEDGER_CHANGED = "fleet:ledger-changed";
export function announceLedgerChange() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(LEDGER_CHANGED));
}

function nginxFor(value: Json | null | undefined, site: string | null | undefined): Set<string> {
  const out = new Set<string>();
  if (!site || !value || typeof value !== "object" || Array.isArray(value)) return out;
  const list = (value as Record<string, unknown>)[site];
  if (Array.isArray(list)) for (const a of list) if (typeof a === "string") out.add(normalIp(a));
  return out;
}

/**
 * The open permanent blocks Fleet recorded for one site and its server (the
 * server's UFW rows have no site), each with what the read-backs say about it.
 * With siteId absent, only the server's own rows.
 */
export function useBlockLedger({
  serverId,
  siteId,
  siteUrl,
  enabled = true,
}: {
  serverId: number;
  siteId?: number;
  siteUrl?: string | null;
  enabled?: boolean;
}) {
  const supabase = useMemo(() => createClient(), []);
  const [rows, setRows] = useState<BlockRow[] | null>(null);
  const [fw, setFw] = useState<{ ufw: Set<string>; nginx: Set<string> } | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    const bump = () => setTick((n) => n + 1);
    window.addEventListener(LEDGER_CHANGED, bump);
    return () => window.removeEventListener(LEDGER_CHANGED, bump);
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    (async () => {
      const ledger = supabase
        .from("ip_blocks")
        .select("*")
        .eq("server_id", serverId)
        .is("removed_at", null)
        .or(siteId !== undefined ? `site_id.is.null,site_id.eq.${siteId}` : "site_id.is.null")
        .order("created_at", { ascending: false });
      const state = supabase
        .from("server_firewall_state")
        .select("ufw_denied_ips,nginx_denies")
        .eq("server_id", serverId)
        .maybeSingle();
      const [l, s] = await Promise.all([ledger, state]);
      if (cancelled) return;
      if (l.error) console.error("Block ledger fetch failed", l.error);
      setRows((l.data ?? []) as BlockRow[]);
      setFw(
        s.data
          ? {
              ufw: new Set((s.data.ufw_denied_ips ?? []).map(normalIp)),
              nginx: nginxFor(s.data.nginx_denies, siteUrl),
            }
          : null,
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [supabase, serverId, siteId, siteUrl, enabled, tick]);

  const hasCloudflare = !!rows?.some((r) => r.layer === "cloudflare");
  const cf = useCloudflareIpRules(enabled && hasCloudflare);
  const { readFor } = cf;
  const cfRead = useMemo(() => readFor(siteUrl), [readFor, siteUrl]);

  const entries = useMemo<LedgerEntry[] | null>(() => {
    if (!rows) return null;
    return rows.map((row) => ({
      row,
      status: blockStatus(row, {
        serverIps: fw ? (row.layer === "ufw" ? fw.ufw : fw.nginx) : null,
        cloudflare: row.layer === "cloudflare" ? cfRead : null,
      }),
    }));
  }, [rows, fw, cfRead]);

  /** The entries per address, in ledger order. */
  const byIp = useMemo(() => {
    const m = new Map<string, LedgerEntry[]>();
    for (const e of entries ?? []) {
      const k = normalIp(e.row.ip);
      m.set(k, [...(m.get(k) ?? []), e]);
    }
    return m;
  }, [entries]);

  return { entries, byIp, reload: () => setTick((n) => n + 1) };
}
