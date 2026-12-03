"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2, ShieldBan, ShieldCheck, SlidersHorizontal } from "lucide-react";
import type { FormEvent } from "react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { cn, tie } from "@/lib/utils";
import { Button, Callout, CodeBlock, Input, Modal, Segmented, StatusPill } from "@/components/ui";
import {
  REPEAT_DAYS,
  actionAddress,
  buildDayBan,
  buildPermanentBlock,
  buildUnblock,
  historyOf,
  isRepeatOffender,
  type BanEvent,
  type History,
  type PermanentLayer,
} from "@/lib/fail2ban-actions";
import type { ZoneRef } from "@/lib/fail2ban";
import { normalIp } from "@/lib/ip-block-status";
import { LAYER_LABELS, type Layer } from "@/lib/ip-blocking";
import { announceLedgerChange, useBlockLedger } from "@/components/security/use-block-ledger";
import type { Database } from "@/lib/database.types";

type BlockRow = Database["public"]["Tables"]["ip_blocks"]["Row"];

/** Where an address was seen banned: the server, and the site when the ban was one site's. */
export type BanContext = {
  serverId: number;
  /** The site folder, when the address is banned by (or being managed for) one site. */
  site: string | null;
  /** The site's row in Fleet's sites table, for the ledger. Absent for folders that are not GridPane sites. */
  siteId?: number;
  /** The Cloudflare zone the site's jails ban in (siteStatus().zone). */
  zone: ZoneRef | null;
  /** The site's 24-hour jail, when it is running. */
  dayJail: string | null;
  /** Jails holding the address at the last report. */
  heldIn: string[];
};

const since = () => new Date(Date.now() - REPEAT_DAYS * 86_400_000).toISOString();

/* ------------------------------------------------------------------ */
/* Data                                                               */
/* ------------------------------------------------------------------ */

/**
 * The fleet's ban log for some addresses, over the window the log keeps
 * (fail2ban_events is pruned to 30 days). One query for a whole list.
 */
export function useBanHistory(ips: readonly string[]): Map<string, History> | null {
  const supabase = useMemo(() => createClient(), []);
  const key = Array.from(new Set(ips)).sort().join(",");
  const [state, setState] = useState<{ key: string; map: Map<string, History> } | null>(null);

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    (async () => {
      const list = key.split(",");
      const { data, error } = await supabase
        .from("fail2ban_events")
        .select("server_id,site,jail,ip,event,at")
        .in("ip", list)
        .eq("event", "ban")
        .gte("at", since())
        .order("at", { ascending: false })
        .limit(2000);
      if (cancelled) return;
      if (error) console.error("Ban history fetch failed", error);
      const events = (data ?? []) as BanEvent[];
      setState({ key, map: new Map(list.map((ip) => [ip, historyOf(ip, events)])) });
    })();
    return () => {
      cancelled = true;
    };
  }, [supabase, key]);

  if (!key) return new Map();
  return state?.key === key ? state.map : null;
}

export type RepeatEntry = { ip: string; history: History };

/** Addresses one site banned more than once in the window, most bans first. */
export function useSiteRepeatBans(serverId: number, site: string, reportedAt: string): RepeatEntry[] | null {
  const supabase = useMemo(() => createClient(), []);
  const [entries, setEntries] = useState<RepeatEntry[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from("fail2ban_events")
        .select("server_id,site,jail,ip,event,at")
        .eq("server_id", serverId)
        .eq("site", site)
        .eq("event", "ban")
        .gte("at", since())
        .order("at", { ascending: false })
        .limit(2000);
      if (cancelled) return;
      if (error) console.error("Repeat bans fetch failed", error);
      const events = (data ?? []) as BanEvent[];
      const ips = Array.from(new Set(events.map((e) => e.ip)));
      setEntries(
        ips
          .map((ip) => ({ ip, history: historyOf(ip, events) }))
          .filter((e) => e.history.bans >= 2)
          .sort((a, b) => b.history.bans - a.history.bans || (b.history.last ?? "").localeCompare(a.history.last ?? ""))
          .slice(0, 10),
      );
    })();
    return () => {
      cancelled = true;
    };
    // reportedAt: a new report may have logged a new ban.
  }, [supabase, serverId, site, reportedAt]);

  return entries;
}

/** Fleet's own ledger of permanent blocks for one address, still open. */
function useOpenBlocks(open: boolean, ip: string, serverId: number) {
  const supabase = useMemo(() => createClient(), []);
  const [rows, setRows] = useState<BlockRow[] | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!open || !ip) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from("ip_blocks")
        .select("*")
        .eq("ip", ip)
        .is("removed_at", null)
        .eq("server_id", serverId)
        .order("created_at", { ascending: false });
      if (cancelled) return;
      if (error) console.error("Ledger fetch failed", error);
      setRows((data ?? []) as BlockRow[]);
    })();
    return () => {
      cancelled = true;
    };
  }, [supabase, open, ip, serverId, tick]);

  return { rows, reload: () => setTick((n) => n + 1) };
}

/* ------------------------------------------------------------------ */
/* The button and the modal                                           */
/* ------------------------------------------------------------------ */

export type Mode = "unblock" | "day" | "permanent";

/** "Manage", beside a banned address. Opens the modal for that address. */
export function ManageBanButton({
  ip,
  ctx,
  label = "Manage",
  initialMode,
}: {
  ip: string;
  ctx: BanContext;
  label?: string;
  /** The choice the modal opens on. Unblock unless the list it sits in says otherwise. */
  initialMode?: Mode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)} aria-label={`${label} ${ip}`}>
        <SlidersHorizontal size={14} strokeWidth={1.75} aria-hidden="true" />
        {label}
      </Button>
      {open && <Fail2BanIpActions open={open} onClose={() => setOpen(false)} ip={ip} ctx={ctx} initialMode={initialMode} />}
    </>
  );
}

/**
 * Any address, typed in: for one the lists above do not show, such as a
 * customer whose ban has already ended, or an address seen in a log line.
 */
export function ManageAnyAddress({ ctx, held }: { ctx: Omit<BanContext, "heldIn">; held: Map<string, string[]> }) {
  const [value, setValue] = useState("");
  const [opened, setOpened] = useState<string | null>(null);
  const address = actionAddress(value);
  const error = value.trim() && !address.ok ? address.error : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (address.ok) setOpened(address.ip);
  };

  return (
    <form data-f2b-any-address onSubmit={submit} className="flex flex-col gap-2" noValidate>
      <label htmlFor={`f2b-any-${ctx.site ?? ctx.serverId}`} className="sr-only">
        IP address to unblock or block
      </label>
      <div className="flex gap-2">
        <Input
          id={`f2b-any-${ctx.site ?? ctx.serverId}`}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="203.0.113.10"
          spellCheck={false}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          className="min-w-0 flex-1 font-mono"
        />
        <Button type="submit" size="sm" disabled={!address.ok} className="shrink-0">
          <SlidersHorizontal size={14} strokeWidth={1.75} aria-hidden="true" />
          Manage
        </Button>
      </div>
      {/* Two lines held on a phone, one from sm: the hint and an error take the same room, so nothing moves as the address is typed. */}
      <p className={cn("min-h-[36px] text-[12px] leading-[18px] sm:min-h-[18px]", error ? "text-danger" : "text-faint")}>
        {error ?? "Unblock it, block it for a day, or block it for good, even when no jail holds it now."}
      </p>
      {opened && (
        <Fail2BanIpActions
          open
          onClose={() => setOpened(null)}
          ip={opened}
          ctx={{ ...ctx, heldIn: held.get(opened) ?? [] }}
        />
      )}
    </form>
  );
}

const LAYER_TEXT: Record<PermanentLayer, { label: string; detail: string }> = {
  cloudflare: {
    label: "Cloudflare",
    detail: "Stops it at the edge for every hostname in the zone, before it reaches the server.",
  },
  ufw: {
    label: "UFW, the server's firewall",
    detail: "Every port, every site on this server: SSH and direct hits too. It cannot see visitors who come through Cloudflare.",
  },
  nginx: {
    label: "nginx, this site only",
    detail: "Works behind Cloudflare too, but the request still reaches the server.",
  },
};

/**
 * Fail2BanIpActions — unblock an address, block it for a day, or block it for
 * good, as a command to paste on the server. Shows what the fleet's ban log
 * knows about it first, so a repeat offender is plain before the choice.
 */
export function Fail2BanIpActions({
  open,
  onClose,
  ip,
  ctx,
  initialMode = "unblock",
}: {
  open: boolean;
  onClose: () => void;
  ip: string;
  ctx: BanContext;
  initialMode?: Mode;
}) {
  const supabase = useMemo(() => createClient(), []);
  const address = actionAddress(ip);
  const historyMap = useBanHistory(address.ok ? [address.ip] : []);
  const history = address.ok ? (historyMap?.get(address.ip) ?? null) : null;
  const repeat = history ? isRepeatOffender(history) : false;
  const ledger = useOpenBlocks(open, address.ok ? address.ip : "", ctx.serverId);
  // The same rows with what the read-backs say, for the "Blocked for good" line.
  const standing = useBlockLedger({ serverId: ctx.serverId, siteId: ctx.siteId, siteUrl: ctx.site, enabled: open });
  const standingHere = address.ok ? (standing.byIp.get(normalIp(address.ip)) ?? []) : [];

  const [mode, setMode] = useState<Mode>(initialMode === "day" && !ctx.dayJail ? "unblock" : initialMode);
  const zoneTarget = ctx.zone ? { id: ctx.zone.zone_id, name: ctx.zone.name } : null;
  const [layers, setLayers] = useState<PermanentLayer[]>(() =>
    zoneTarget ? ["cloudflare"] : ctx.site ? ["nginx"] : ["ufw"],
  );
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  const built = useMemo(() => {
    if (!address.ok) return null;
    try {
      if (mode === "unblock") return buildUnblock({ ip: address.ip, zone: zoneTarget, site: ctx.site });
      if (mode === "day") return ctx.dayJail ? buildDayBan({ ip: address.ip, jail: ctx.dayJail, zone: zoneTarget }) : null;
      return layers.length
        ? buildPermanentBlock({ ip: address.ip, layers, zone: zoneTarget, site: ctx.site, reason, today: new Date() })
        : null;
    } catch (e) {
      console.error(e);
      return null;
    }
    // zoneTarget is derived from ctx.zone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address.ok && address.ip, mode, ctx.zone, ctx.site, ctx.dayJail, layers, reason]);

  const toggleLayer = (l: PermanentLayer) =>
    setLayers((prev) => (prev.includes(l) ? prev.filter((x) => x !== l) : [...prev, l]));

  /** Site-scoped ledger rows need the site's Fleet id; UFW rows belong to the server. */
  const recordable = layers.filter((l) => l === "ufw" || ctx.siteId !== undefined);

  const record = async () => {
    if (!address.ok || recordable.length === 0) return;
    setSaving(true);
    const { error } = await supabase.from("ip_blocks").insert(
      recordable.map((l) => ({
        ip: address.ip,
        layer: l,
        scope: l === "ufw" ? "server" : "site",
        server_id: ctx.serverId,
        site_id: l === "ufw" ? null : (ctx.siteId ?? null),
        reason: reason.trim() || null,
      })),
    );
    setSaving(false);
    if (error) {
      toast.error(error.message || "Could not record the block.");
      return;
    }
    toast.success(`Recorded ${address.ip} in the ledger. Run the command on the server to apply it.`);
    ledger.reload();
    announceLedgerChange();
  };

  const closeLedger = async () => {
    if (!ledger.rows?.length) return;
    setSaving(true);
    const stamp = new Date().toISOString();
    const { error } = await supabase
      .from("ip_blocks")
      .update({ removed_at: stamp })
      .in(
        "id",
        ledger.rows.map((r) => r.id),
      );
    setSaving(false);
    if (error) {
      toast.error(error.message || "Could not update the ledger.");
      return;
    }
    toast.success(`Closed ${ledger.rows.length === 1 ? "1 entry" : `${ledger.rows.length} entries`} for ${address.ok ? address.ip : ip}.`);
    ledger.reload();
    announceLedgerChange();
  };

  const modeOptions = [
    { value: "unblock", label: "Unblock" },
    ...(ctx.dayJail ? [{ value: "day", label: "Block for a day" }] : []),
    { value: "permanent", label: "Block permanently" },
  ];

  const where = ctx.site ?? "this server";

  return (
    <Modal open={open} onClose={onClose} title={address.ok ? address.ip : ip} meta={where} className="max-w-2xl">
      <div data-f2b-actions className="flex flex-col gap-5">
        {!address.ok ? (
          <Callout tone="danger">{address.error}</Callout>
        ) : (
          <>
            {/* What is known about the address. */}
            <dl className="grid grid-cols-1 gap-x-6 gap-y-3 border-b border-border pb-4 sm:grid-cols-2">
              <div className="min-w-0">
                <dt className="eyebrow text-faint">Blocked now</dt>
                <dd className="mt-1 text-[12.5px] leading-relaxed">
                  {ctx.heldIn.length === 0 ? (
                    <span className="text-muted-foreground">{tie("Not at the last report")}</span>
                  ) : (
                    <span className="font-mono text-[11.5px] [overflow-wrap:anywhere]">{ctx.heldIn.join(", ")}</span>
                  )}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="eyebrow text-faint">{`Bans in ${REPEAT_DAYS} days, whole fleet`}</dt>
                <dd className="mt-1 flex min-h-[21px] flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] leading-relaxed">
                  {history === null ? (
                    <span aria-hidden="true" className="block h-[10px] w-28 animate-pulse rounded-sm bg-panel-2" />
                  ) : (
                    <>
                      <span className="tabular-nums">{history.bans === 0 ? "None logged" : `${history.bans} ${history.bans === 1 ? "ban" : "bans"}`}</span>
                      {history.sites.length > 0 && (
                        <span className="text-muted-foreground [overflow-wrap:anywhere]">
                          {`on ${history.sites.join(", ")}${history.servers.length > 1 ? ` (${history.servers.length} servers)` : ""}`}
                        </span>
                      )}
                      {repeat && <StatusPill tone="warn">Repeat offender</StatusPill>}
                    </>
                  )}
                </dd>
              </div>
              <div className="min-w-0 sm:col-span-2">
                <dt className="eyebrow text-faint">Blocked for good</dt>
                <dd data-f2b-standing className="mt-1 flex min-h-[21px] flex-wrap items-center gap-x-3 gap-y-1.5 text-[12.5px] leading-relaxed">
                  {standing.entries === null ? (
                    <span aria-hidden="true" className="block h-[10px] w-28 animate-pulse rounded-sm bg-panel-2" />
                  ) : standingHere.length === 0 ? (
                    <span className="text-muted-foreground">{tie("Not in Fleet's ledger")}</span>
                  ) : (
                    standingHere.map(({ row, status }) => (
                      <span key={row.id} className="inline-flex max-w-full flex-wrap items-center gap-1.5">
                        <span>{LAYER_LABELS[row.layer as Layer] ?? row.layer}</span>
                        <StatusPill tone={status.tone} className="max-w-full whitespace-normal">{status.label}</StatusPill>
                      </span>
                    ))
                  )}
                </dd>
              </div>
            </dl>

            <Segmented options={modeOptions} value={mode} onChange={(v) => setMode(v as Mode)} className="self-start" />

            {mode === "unblock" && (
              <div className="flex flex-col gap-4">
                <p className="text-pretty text-[12.5px] leading-relaxed text-muted-foreground">
                  {tie(
                    `Releases it from every Fail2Ban jail on the server${zoneTarget ? ` and clears Fail2Ban's rule at Cloudflare for ${zoneTarget.name}` : ""}, then lifts any permanent block Fleet made for it (Cloudflare, UFW, nginx). A Cloudflare rule made by hand is reported, never touched.`,
                  )}
                </p>
                {built && (
                  <CodeBlock
                    label="paste on the server"
                    kind="command"
                    code={built.script}
                    copyLabel="Copy commands"
                    footnote="It ends with one RESULT line, read back from the server. The Cloudflare token stays on the server: the script reads it from its root-only file."
                  />
                )}
                <Callout tone="note" title="It can come back">
                  {`Three failed sign-ins in ten minutes ban an address again. A customer who keeps getting banned is often signing in with an email that has no account on the site: the log lines show the name they tried.`}
                </Callout>
                {ledger.rows && ledger.rows.length > 0 && (
                  <div className="flex flex-col gap-2 border-t border-border pt-4">
                    <p className="text-pretty text-[12.5px] leading-relaxed text-muted-foreground">
                      {tie(
                        `Fleet's ledger lists ${ledger.rows.length === 1 ? "a permanent block" : `${ledger.rows.length} permanent blocks`} for this address on this server (${ledger.rows.map((r) => r.layer).join(", ")}). The command lifts them; once its RESULT says so, close them here.`,
                      )}
                    </p>
                    <Button size="sm" onClick={closeLedger} disabled={saving} className="self-start">
                      {saving ? <Loader2 size={14} strokeWidth={1.75} className="animate-spin" /> : <ShieldCheck size={14} strokeWidth={1.75} />}
                      Close in the ledger
                    </Button>
                  </div>
                )}
              </div>
            )}

            {mode === "day" && ctx.dayJail && (
              <div className="flex flex-col gap-4">
                <p className="text-pretty text-[12.5px] leading-relaxed text-muted-foreground">
                  {tie(
                    `Puts it in ${ctx.site}'s 24-hour jail by hand. The jail's own actions run: a block${zoneTarget ? ` at Cloudflare for ${zoneTarget.name}` : ""} and on the server's firewall. It ends by itself after 24 hours.`,
                  )}
                </p>
                {built && <CodeBlock label="paste on the server" kind="command" code={built.script} copyLabel="Copy commands" />}
              </div>
            )}

            {mode === "permanent" && (
              <div className="flex flex-col gap-4">
                <fieldset className="flex flex-col gap-1">
                  <legend className="eyebrow mb-1 text-faint">Where to block it</legend>
                  {(["cloudflare", "ufw", "nginx"] as PermanentLayer[]).map((l) => {
                    const disabled = (l === "cloudflare" && !zoneTarget) || (l === "nginx" && !ctx.site);
                    const why =
                      l === "cloudflare" && !zoneTarget
                        ? "This site's jails ban in no Cloudflare zone, so there is no zone to block in."
                        : l === "nginx" && !ctx.site
                          ? "Open the site to block it in its own nginx include."
                          : LAYER_TEXT[l].detail;
                    return (
                      <label
                        key={l}
                        className={cn(
                          "flex cursor-pointer gap-3 border-b border-border py-2.5",
                          disabled && "cursor-not-allowed opacity-60",
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={layers.includes(l)}
                          disabled={disabled}
                          onChange={() => toggleLayer(l)}
                          className="mt-0.5 h-[15px] w-[15px] shrink-0 accent-[var(--primary)]"
                        />
                        <span className="flex min-w-0 flex-col gap-0.5">
                          <span className="text-[12.5px] font-semibold leading-tight">
                            {l === "cloudflare" && zoneTarget ? `Cloudflare, ${zoneTarget.name}` : LAYER_TEXT[l].label}
                          </span>
                          <span className="text-pretty text-[12px] leading-relaxed text-muted-foreground">{tie(why)}</span>
                        </span>
                      </label>
                    );
                  })}
                </fieldset>

                <div className="flex flex-col gap-1.5">
                  <label className="eyebrow text-faint" htmlFor="f2b-perm-reason">
                    Reason <span className="normal-case tracking-normal">(optional, goes in the rule&apos;s note)</span>
                  </label>
                  <Input
                    id="f2b-perm-reason"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Password guessing, banned 4 times"
                    maxLength={80}
                    className="w-full"
                  />
                </div>

                {layers.length === 0 ? (
                  <p className="text-[12px] text-faint">Choose at least one place to block it.</p>
                ) : (
                  built && (
                    <CodeBlock
                      label="paste on the server"
                      kind="command"
                      code={built.script}
                      copyLabel="Copy commands"
                      footnote="Fail2Ban never removes these: the Cloudflare rule's note marks it permanent. Unblock lifts them."
                    />
                  )
                )}

                <div className="flex flex-col gap-2 border-t border-border pt-4">
                  <Button variant="solid" onClick={record} disabled={saving || recordable.length === 0} className="w-full">
                    {saving ? <Loader2 size={14} strokeWidth={1.75} className="animate-spin" /> : <ShieldBan size={14} strokeWidth={1.75} />}
                    Record in the ledger
                  </Button>
                  <p className="text-pretty text-[11.5px] leading-relaxed text-faint">
                    {tie(
                      recordable.length < layers.length
                        ? "This folder is not a site in Fleet, so only the UFW block can be recorded. The command works either way."
                        : "The ledger is what Fleet shows under Block an IP address. It records what you chose; the RESULT line is what proves it.",
                    )}
                  </p>
                </div>
              </div>
            )}

            {address.warning && (
              <Callout tone="warning" title="Check this">
                {address.warning}
              </Callout>
            )}
          </>
        )}

        <div className="flex justify-end border-t border-border pt-4">
          <Button variant="solid" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** A small badge for a banned address with three or more bans in the window (REPEAT_BANS). */
export function RepeatPill({ history }: { history: History | undefined }) {
  if (!history || !isRepeatOffender(history)) return null;
  return (
    <StatusPill tone="warn">{`${history.bans} bans in ${REPEAT_DAYS} days`}</StatusPill>
  );
}
