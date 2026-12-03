"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Check, ChevronDown, Clock, Minus, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { Callout, Copyable, Skeleton, StatusPill, SummaryAge, SummaryFigure, SummaryStrip } from "@/components/ui";
import {
  KIND_META,
  KIND_ORDER,
  REPORT_INTERVAL_MINUTES,
  SITE_LIST_COLUMNS,
  ageText,
  banEnds,
  gridpaneJails,
  kindOfJail,
  otherServerJails,
  plural,
  serverSummary,
  siteStatus,
  tie,
  untilText,
  type CheckState,
  type F2bBan,
  type F2bLogLine,
  type F2bServerJail,
  type ServerF2bRow,
  type SiteF2bRow,
  type SiteStatus,
  type ZoneRef,
} from "@/lib/fail2ban";
import { fail2BanRow, serverHref, siteHref, type F2bLoaded } from "@/lib/detail-tabs";
import { ManageAnyAddress, ManageBanButton, RepeatPill, useBanHistory, useSiteRepeatBans, type BanContext } from "@/components/security/fail2ban-ip-actions";
import { useBlockLedger, type LedgerEntry } from "@/components/security/use-block-ledger";
import { normalIp } from "@/lib/ip-block-status";
import { LAYER_LABELS, type Layer } from "@/lib/ip-blocking";
import { REPEAT_DAYS } from "@/lib/fail2ban-actions";

/* ------------------------------------------------------------------ */
/* Data                                                               */
/* ------------------------------------------------------------------ */

/**
 * One server's Fail2Ban report: the server row, its sites, and the Cloudflare
 * zones to join against. Refetches when the server's row changes, which is the
 * same realtime pattern the live telemetry uses; the report function writes
 * that row last, so the site rows are already in when the change arrives.
 *
 * Call it once per page and pass the answer down: supabase-js hands a second
 * caller the same channel, and adding a listener to a joined channel throws.
 */
export function useFail2Ban(serverId: number | undefined): F2bLoaded {
  const supabase = useMemo(() => createClient(), []);
  const [state, setState] = useState<F2bLoaded>({ status: "loading" });

  useEffect(() => {
    if (!serverId) return;
    let cancelled = false;

    async function load() {
      const [serverRes, sitesRes, zonesRes] = await Promise.all([
        supabase.from("server_fail2ban_state").select("*").eq("server_id", serverId).maybeSingle(),
        supabase.from("site_fail2ban_state").select(SITE_LIST_COLUMNS).eq("server_id", serverId).order("site"),
        supabase.from("cloudflare_zones").select("zone_id,name"),
      ]);
      if (cancelled) return;
      const error = serverRes.error ?? sitesRes.error ?? zonesRes.error;
      if (error) {
        setState({ status: "error", message: error.message });
        return;
      }
      setState({
        status: "ready",
        server: (serverRes.data as ServerF2bRow | null) ?? null,
        sites: ((sitesRes.data ?? []) as unknown as Omit<SiteF2bRow, "log_lines">[]).map((r) => ({
          ...r,
          log_lines: [],
        })),
        zones: (zonesRes.data ?? []) as ZoneRef[],
      });
    }

    load();
    const channel = supabase
      .channel(`server-${serverId}-fail2ban`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "server_fail2ban_state", filter: `server_id=eq.${serverId}` },
        () => load()
      )
      .subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [supabase, serverId]);

  return state;
}

/**
 * The viewer's clock, ticking. A status is only as good as its report is
 * recent, and a server that goes silent sends no event to react to: without
 * this, a page left open would stay green forever.
 */
export function useNow(everyMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), everyMs);
    return () => window.clearInterval(id);
  }, [everyMs]);
  return now;
}

/** The newest log lines one site wrote. Fetched only where they are shown. */
function useLogLines(serverId: number, site: string, reportedAt: string) {
  const supabase = useMemo(() => createClient(), []);
  const [lines, setLines] = useState<F2bLogLine[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from("site_fail2ban_state")
        .select("log_lines")
        .eq("server_id", serverId)
        .eq("site", site)
        .maybeSingle();
      if (cancelled) return;
      if (error) console.error("Log lines fetch failed", error);
      setLines(((data?.log_lines as F2bLogLine[] | undefined) ?? []).filter((l) => l && typeof l.m === "string"));
    })();
    return () => {
      cancelled = true;
    };
    // reportedAt: refetch when a new report lands.
  }, [supabase, serverId, site, reportedAt]);
  return lines;
}

/**
 * Every jail on the server that holds each address at the last report: the
 * sites' own and the server's (GridPane's, sshd). One address is often in two
 * at once, a site's jail and GridPane's, from the same log line.
 */
function jailsByIp(server: ServerF2bRow | null, sites: readonly SiteF2bRow[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const add = (ip: string, jail: string) => map.set(ip, [...(map.get(ip) ?? []), jail]);
  for (const s of sites) for (const b of s.bans) add(b.ip, b.jail);
  for (const j of server?.server_jails ?? []) for (const b of j.bans ?? []) add(b.ip, b.jail);
  return map;
}

/** The context the Manage button needs for one site's bans. */
function siteContext(row: SiteF2bRow, status: SiteStatus, siteId: number | undefined): Omit<BanContext, "heldIn"> {
  const day = row.jails.find((j) => j.kind === "x" && j.running);
  return { serverId: row.server_id, site: row.site, siteId, zone: status.zone, dayJail: day?.name ?? null };
}

/* ------------------------------------------------------------------ */
/* Server view                                                        */
/* ------------------------------------------------------------------ */

/**
 * ServerFail2BanPanel — every site on one server with its status.
 *
 * Sites with active blocks come first, then anything not working, then the
 * rest. GridPane's own jails are listed apart: they are the server's, and a ban
 * of theirs is never counted as a site's.
 */
export function ServerFail2BanPanel({
  data,
  siteIds,
}: {
  data: F2bLoaded;
  /** hostname → sites.id, for the folders that are GridPane sites. */
  siteIds: Record<string, number>;
}) {
  const now = useNow();
  const [open, setOpen] = useState<string | null>(null);

  return (
    <section data-f2b-server-panel className="flex flex-col gap-5">
      <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-2">
        <h2 className="text-balance text-[20px] font-extrabold tracking-[-0.02em]">Fail2Ban behind Cloudflare</h2>
        <span className="eyebrow text-muted-foreground">each site&apos;s own jails</span>
      </div>

      {data.status === "loading" ? (
        <Skeleton className="h-24 w-full" />
      ) : data.status === "error" ? (
        <Callout tone="danger" live>
          {"The Fail2Ban report could not be read: "}
          <span className="font-mono text-[11.5px]">{data.message}</span>
        </Callout>
      ) : (
        <ServerBody data={data} now={now} open={open} setOpen={setOpen} siteIds={siteIds} />
      )}
    </section>
  );
}

function ServerBody({
  data,
  now,
  open,
  setOpen,
  siteIds,
}: {
  data: Extract<F2bLoaded, { status: "ready" }>;
  now: Date;
  open: string | null;
  setOpen: (site: string | null) => void;
  siteIds: Record<string, number>;
}) {
  const { server, sites, zones } = data;
  const summary = useMemo(() => serverSummary(sites, server, zones, now), [sites, server, zones, now]);
  const held = useMemo(() => jailsByIp(server, sites), [server, sites]);

  if (!server) {
    return (
      <Callout tone="warning" live title="Not reported">
        This server&apos;s agent has not sent a Fail2Ban report. Reports come from the telemetry agent every{" "}
        {REPORT_INTERVAL_MINUTES} minutes, once the current agent is on the server.
      </Callout>
    );
  }

  const stale = summary.stale;
  const gp = gridpaneJails(server);
  const others = otherServerJails(server);

  return (
    <>
      {/* The one-line summary. */}
      <SummaryStrip data-f2b-summary stale={stale}>
        <SummaryFigure
          value={stale ? "0" : String(summary.working)}
          of={String(summary.total)}
          label={summary.total === 1 ? "site working" : "sites working"}
        />
        <SummaryFigure value={String(summary.activeBlocks)} label={summary.activeBlocks === 1 ? "active block" : "active blocks"} />
        <SummaryAge stale={stale}>{tie(`${stale ? "Not reported: last report" : "Last report"} ${ageText(server.reported_at, now)}`)}</SummaryAge>
      </SummaryStrip>

      {stale && (
        <Callout tone="warning" live title="This server has stopped reporting">
          Reports are due every {REPORT_INTERVAL_MINUTES} minutes and the last one is {ageText(server.reported_at, now)}.
          Every status below is what the server last said, not what is true now.
        </Callout>
      )}
      {!stale && !server.fail2ban_running && (
        <Callout tone="danger" live title="Fail2Ban is not running on this server">
          {server.fail2ban_present ? "It is installed but not answering." : "It is not installed."} Nothing is being
          banned here, at Cloudflare or locally.
        </Callout>
      )}
      {!stale && server.fail2ban_running && !server.token_file_present && (
        <Callout tone="danger" live title="The Cloudflare token file is missing">
          {"Without it no ban from this server can reach Cloudflare. Local firewall bans still\u00a0work."}
        </Callout>
      )}

      {/* Sites */}
      {summary.entries.length === 0 ? (
        <Note>The server&apos;s report lists no WordPress sites.</Note>
      ) : (
        <ul data-f2b-site-list className="flex flex-col border-t-2 border-foreground">
          {summary.entries.map(({ row, status, bans }) => {
            const isOpen = open === row.site;
            const id = `f2b-${row.site.replace(/[^a-z0-9]/gi, "-")}`;
            return (
              <li key={row.site} data-f2b-site={row.site} data-status={status.key} className="border-b border-border">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-controls={id}
                  onClick={() => setOpen(isOpen ? null : row.site)}
                  className="flex min-h-11 w-full flex-col gap-1.5 py-3 text-left transition-colors duration-150 hover:bg-panel-2/60 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary"
                >
                  <span className="flex w-full flex-wrap items-center gap-x-3 gap-y-1.5">
                    <span className="min-w-0 break-words text-[13px] font-bold leading-tight [overflow-wrap:anywhere]">
                      {row.site}
                    </span>
                    <span className="ml-auto flex shrink-0 items-center gap-2">
                      <StatusPill tone={status.tone} led>
                        {status.label}
                      </StatusPill>
                      <ChevronDown
                        size={14}
                        strokeWidth={1.75}
                        aria-hidden="true"
                        className={cn("text-muted-foreground transition-transform duration-150", isOpen && "rotate-180")}
                      />
                    </span>
                  </span>
                  <span className="flex flex-wrap gap-x-4 gap-y-0.5 font-mono text-[10.5px] text-muted-foreground">
                    <span className={cn(bans > 0 && "font-semibold text-foreground")}>
                      {status.key === "not-reported" ? "blocks unknown" : `${bans} blocked now`}
                    </span>
                    <span>{plural(row.log_24h, "failure", "failures")} in 24 hours</span>
                  </span>
                  {status.key !== "working" && (
                    <span className="text-pretty text-[12px] leading-relaxed text-muted-foreground">{tie(status.reason)}</span>
                  )}
                </button>
                {isOpen && (
                  <div id={id} className="pb-5 pt-1">
                    <SiteDetail row={row} status={status} now={now} siteId={siteIds[row.site.toLowerCase()]} held={held} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {summary.skipped.map((s) => (
        <Note key={s.site}>
          <span className="font-mono text-muted-foreground">{s.site}</span>
          {` is not counted. ${s.why}`}
        </Note>
      ))}
      {server.orphan_jails.length > 0 && (
        <Note>
          <span className="font-mono text-muted-foreground">{server.orphan_jails.map((j) => j.name).join(", ")}</span>
          {server.orphan_jails.length === 1 ? " belongs" : " belong"} to a site whose folder is no longer on
          the{"\u00a0"}server.
        </Note>
      )}

      {/* GridPane's own jails — the server's, never a site's. */}
      <div data-f2b-gridpane className="flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border pb-1.5">
          <span className="eyebrow">GridPane&apos;s own jails</span>
          <span className="font-mono text-[10.5px] text-muted-foreground">server-wide · not counted as any site&apos;s</span>
        </div>
        {gp.length === 0 ? (
          <Note>None of GridPane&apos;s WordPress jails is running on this server.</Note>
        ) : (
          <ul className="flex flex-col">
            {gp.map((j) => (
              <ServerJailRow key={j.name} jail={j} now={now} stale={stale} serverId={server.server_id} held={held} />
            ))}
          </ul>
        )}
        <Note>
          {server.gpcloudflare_conf
            ? "GridPane's old gpcloudflare.conf is still on this server. A jail above that lists gpcloudflare bans across the whole Cloudflare account through the old Global API Key, not in one site's zone."
            : "No old gpcloudflare.conf on this server. These jails ban in the local firewall only, which does not stop visitors who come through Cloudflare."}
        </Note>
        {others.length > 0 && (
          <Note>
            Other jails on this server:{" "}
            <span className="font-mono text-muted-foreground">
              {others.map((j) => `${j.name} (${stale ? "?" : (j.banned_now ?? 0)} blocked)`).join(", ")}
            </span>
            .
          </Note>
        )}
      </div>
    </>
  );
}

function ServerJailRow({
  jail,
  now,
  stale,
  serverId,
  held,
}: {
  jail: F2bServerJail;
  now: Date;
  stale: boolean;
  serverId: number;
  held: Map<string, string[]>;
}) {
  const accountWide = jail.actions.includes("gpcloudflare");
  return (
    <li className="flex flex-col gap-1.5 border-b border-border py-2.5">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-mono text-[12.5px] font-semibold">{jail.name}</span>
        <span className="font-mono text-[10.5px] text-muted-foreground"><Counters j={jail} /></span>
        <span className="ml-auto">
          {accountWide ? (
            <StatusPill tone="warn">Account-wide, old key</StatusPill>
          ) : (
            <StatusPill tone="neutral">Local firewall only</StatusPill>
          )}
        </span>
      </div>
      {!stale && jail.bans.length > 0 && (
        <BanList bans={jail.bans} now={now} held={held} ctx={{ serverId, site: null, zone: null, dayJail: null }} />
      )}
    </li>
  );
}

/* ------------------------------------------------------------------ */
/* Site view                                                          */
/* ------------------------------------------------------------------ */

/**
 * SiteFail2BanSection — one site's status on that site's own page: every
 * check, the three jails, who is blocked right now, and the newest log lines.
 */
export function SiteFail2BanSection({
  data,
  serverId,
  host,
  siteId,
}: {
  data: F2bLoaded;
  serverId: number | undefined;
  host: string;
  /** This site's row in Fleet, for the block ledger. */
  siteId?: number;
}) {
  const now = useNow();

  const body = (() => {
    if (!serverId) return <Note>This site is not attached to a server, so there is no report to read.</Note>;
    if (data.status === "loading") return <Skeleton className="h-24 w-full" />;
    if (data.status === "error") {
      return (
        <Callout tone="danger" live>
          {"The Fail2Ban report could not be read: "}
          <span className="font-mono text-[11.5px]">{data.message}</span>
        </Callout>
      );
    }
    const row = fail2BanRow(data.sites, host);
    const status = siteStatus(row, data.server, data.zones, now);
    return (
      <>
        <StatusLine status={status} />
        {row && <SiteDetail row={row} status={status} now={now} siteId={siteId} held={jailsByIp(data.server, data.sites)} openLink={false} />}
      </>
    );
  })();

  return (
    <section data-f2b-site-section className="flex flex-col gap-5">
      <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-2">
        <h2 className="text-balance text-[20px] font-extrabold tracking-[-0.02em]">Fail2Ban behind Cloudflare</h2>
        {serverId && (
          <Link
            href={serverHref(serverId, "fail2ban")}
            className="eyebrow ml-auto text-foreground underline decoration-primary decoration-[1.5px] underline-offset-[3px] hover:decoration-2"
          >
            Server view
          </Link>
        )}
      </div>
      {body}
    </section>
  );
}

const calloutTone = { danger: "danger", warn: "warning", ok: "success", neutral: "note" } as const;

function StatusLine({ status }: { status: SiteStatus }) {
  return (
    <Callout data-f2b-status={status.key} tone={calloutTone[status.tone]} title={status.label}>
      {tie(status.reason)}
    </Callout>
  );
}

/* ------------------------------------------------------------------ */
/* Shared detail                                                      */
/* ------------------------------------------------------------------ */

function SiteDetail({
  row,
  status,
  now,
  siteId,
  held,
  openLink = true,
}: {
  row: SiteF2bRow;
  status: SiteStatus;
  now: Date;
  siteId?: number;
  /** Every jail on the server holding each address. */
  held: Map<string, string[]>;
  /** The "Open this site" link: off on the site's own page. */
  openLink?: boolean;
}) {
  const stale = status.key === "not-reported";
  const lines = useLogLines(row.server_id, row.site, row.reported_at);
  const ctx = siteContext(row, status, siteId);
  const repeats = useSiteRepeatBans(row.server_id, row.site, row.reported_at);
  const ledger = useBlockLedger({ serverId: row.server_id, siteId, siteUrl: row.site });
  /** Fleet's permanent blocks, one row per address. */
  const standing = useMemo(() => [...ledger.byIp.entries()], [ledger.byIp]);

  return (
    <div data-f2b-detail className="flex flex-col gap-6">
      {/* Checks */}
      <Group title="Checks" meta={`reported ${ageText(row.reported_at, now)}`}>
        <ul className="flex flex-col">
          {status.checks.map((c) => (
            <li key={c.key} data-check={c.key} data-state={c.state} className="flex gap-2.5 border-b border-border py-2.5">
              <CheckIcon state={c.state} />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[12.5px] font-semibold leading-tight">
                  {c.label}
                  <span className="sr-only">{`: ${CHECK_WORD[c.state]}`}</span>
                </span>
                <span className="text-pretty text-[12px] leading-relaxed text-muted-foreground">{tie(c.detail)}</span>
              </span>
            </li>
          ))}
        </ul>
        {stale && (
          <Note>
            {"Only the first check is judged while the report is out of date. The figures below are what the server last\u00a0said."}
          </Note>
        )}
      </Group>

      {/* Jails */}
      <Group title="Jails" meta={row.jails.length ? undefined : "none of its own"}>
        {row.jails.length === 0 ? (
          <Note>This site has no jails of its own on the server.</Note>
        ) : (
          <ul className="flex flex-col">
            {KIND_ORDER.map((k) => {
              const j = row.jails.find((x) => x.kind === k);
              const meta = KIND_META[k];
              return (
                <li key={k} data-jail={k} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-border py-2.5">
                  <span className="text-[12.5px] font-semibold">{meta.label}</span>
                  <span className="text-[11.5px] text-muted-foreground">{`${meta.rule}, banned for ${meta.banText}`}</span>
                  <span className="ml-auto">
                    {!j ? (
                      <StatusPill tone="danger">Missing</StatusPill>
                    ) : j.running ? (
                      <StatusPill tone="ok">Running</StatusPill>
                    ) : (
                      <StatusPill tone="danger">Not running</StatusPill>
                    )}
                  </span>
                  {j && (
                    <span className="flex w-full flex-wrap gap-x-4 gap-y-0.5 font-mono text-[10.5px] text-muted-foreground">
                      <span className="break-all">{j.name}</span>
                      <Counters j={j} />
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Group>

      {/* Bans */}
      <Group
        title="Blocked right now"
        meta={stale ? "unknown: report out of date" : plural(row.bans.length, "address", "addresses")}
      >
        {stale ? (
          <Note>
            Fail2Ban bans expire on their own, so a list from {ageText(row.reported_at, now)} would not describe who is
            blocked now.
          </Note>
        ) : row.bans.length === 0 ? (
          <Note>{"Nobody is blocked by this site's jails at the last\u00a0report."}</Note>
        ) : (
          <BanList bans={row.bans} now={now} held={held} ctx={ctx} standing={ledger.byIp} />
        )}
      </Group>

      {/* Repeat offenders: the ban log, not the current report. */}
      <Group title="Banned more than once" meta={`last ${REPEAT_DAYS} days`}>
        {repeats === null ? (
          <Skeleton className="h-11 w-full" />
        ) : repeats.length === 0 ? (
          <Note>{tie(`No address was banned twice by this site's jails in the last ${REPEAT_DAYS} days.`)}</Note>
        ) : (
          <ul data-f2b-repeats className="flex flex-col">
            {repeats.map(({ ip, history }) => (
              <li key={ip} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border py-2">
                <Copyable value={ip} what="IP address" className="max-w-full shrink-0 text-[12.5px] font-semibold">
                  {/* A long IPv6 address wraps on a narrow phone rather than losing its end. */}
                  <span className="whitespace-normal [overflow-wrap:anywhere]">{ip}</span>
                </Copyable>
                <span className="font-mono text-[10.5px] text-muted-foreground">
                  {`${history.bans} bans${history.last ? `, last ${clock(history.last, now)}` : ""}`}
                </span>
                {/* The count is the line itself: no badge repeating it. */}
                <StandingPill entries={ledger.byIp.get(normalIp(ip))} />
                <span className="ml-auto">
                  <ManageBanButton ip={ip} ctx={{ ...ctx, heldIn: held.get(ip) ?? [] }} initialMode="permanent" />
                </span>
              </li>
            ))}
          </ul>
        )}
      </Group>

      {/* Fleet's own permanent blocks: what "Record in the ledger" saved, and whether it is in place. */}
      <Group
        title="Blocked for good"
        meta={ledger.entries === null ? undefined : plural(standing.length, "address", "addresses")}
      >
        {ledger.entries === null ? (
          <Skeleton className="h-11 w-full" />
        ) : standing.length === 0 ? (
          <Note>{tie("Nothing recorded for this site or its server. Block permanently, then Record in the ledger, and the address is listed here with whether it is in place.")}</Note>
        ) : (
          <>
            <ul data-f2b-standing-list className="flex flex-col">
              {standing.map(([ip, entries]) => (
                <li key={ip} className="flex flex-col gap-1.5 border-b border-border py-2.5">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <Copyable value={entries[0].row.ip} what="IP address" className="max-w-full shrink-0 text-[12.5px] font-semibold">
                      <span className="whitespace-normal [overflow-wrap:anywhere]">{entries[0].row.ip}</span>
                    </Copyable>
                    <span className="font-mono text-[10.5px] text-muted-foreground">
                      {`recorded ${new Date(entries[entries.length - 1].row.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`}
                    </span>
                    <span className="ml-auto">
                      <ManageBanButton ip={entries[0].row.ip} ctx={{ ...ctx, heldIn: held.get(entries[0].row.ip) ?? [] }} />
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                    {entries.map(({ row: r, status }) => (
                      <span key={r.id} className="inline-flex max-w-full flex-wrap items-center gap-1.5 text-[11.5px] text-muted-foreground">
                        {LAYER_LABELS[r.layer as Layer] ?? r.layer}
                        <StatusPill tone={status.tone} className="max-w-full whitespace-normal">{status.label}</StatusPill>
                      </span>
                    ))}
                  </div>
                  {entries.find((e) => e.row.reason)?.row.reason && (
                    <span className="text-[11.5px] text-muted-foreground [overflow-wrap:anywhere]">{entries.find((e) => e.row.reason)?.row.reason}</span>
                  )}
                </li>
              ))}
            </ul>
            <Note>
              {tie("Cloudflare is read once a day, UFW and nginx every few minutes. The same list is in the Firewall section of the Overview tab, and every site's on the Firewall page.")}
            </Note>
          </>
        )}
      </Group>

      {/* Any address: a ban that has ended has no row above to click. */}
      <Group title="Any address" meta="type one in">
        <ManageAnyAddress ctx={ctx} held={held} />
      </Group>

      {/* Log */}
      <Group title="Recent log lines" meta={`${plural(row.log_24h, "failure", "failures")} in 24 hours`}>
        {lines === null ? (
          <Skeleton className="h-16 w-full" />
        ) : lines.length === 0 ? (
          <Note>
            {row.plugin === "off"
              ? "Nothing in the log: the plugin is off, so this site writes no lines."
              : "Nothing in the log for this site. With the plugin on, that is normal for a quiet site."}
          </Note>
        ) : (
          <>
            <ol
              data-f2b-log
              tabIndex={0}
              aria-label={`Newest log lines for ${row.site}`}
              className="flex max-h-72 flex-col overflow-y-auto rounded-md border border-border bg-panel-2 px-3 py-1 focus-visible:outline-2 focus-visible:outline-primary"
            >
              {lines.map((l, i) => (
                <li key={i} className="flex flex-col gap-0.5 border-b border-border py-1.5 last:border-0 sm:flex-row sm:gap-3">
                  <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground sm:w-32">{l.t ? clock(l.t, now) : "time unknown"}</span>
                  <span className="min-w-0 font-mono text-[11.5px] leading-relaxed [overflow-wrap:anywhere]">{l.m}</span>
                </li>
              ))}
            </ol>
            <Note>
              {tie(`The newest ${lines.length === 1 ? "line" : `${lines.length} lines`} this site wrote to /var/log/auth.log, newest first. The 24-hour count leaves out sign-ins that worked.`)}
            </Note>
          </>
        )}
      </Group>

      {openLink && siteId !== undefined && (
        <Link
          href={siteHref(siteId, "fail2ban")}
          className="eyebrow self-start py-2 text-foreground underline decoration-primary decoration-[1.5px] underline-offset-[3px] hover:decoration-2"
        >
          Open this site
        </Link>
      )}
    </div>
  );
}

function BanList({
  bans,
  now,
  held,
  ctx,
  standing,
}: {
  bans: F2bBan[];
  now: Date;
  held: Map<string, string[]>;
  ctx: Omit<BanContext, "heldIn">;
  /** Fleet's permanent blocks by address, when the list belongs to a site. */
  standing?: Map<string, LedgerEntry[]>;
}) {
  const history = useBanHistory(bans.map((b) => b.ip));
  return (
    <ul data-f2b-bans className="flex flex-col">
      {bans.map((b) => {
        const kind = kindOfJail(b.jail);
        const ends = banEnds(b);
        return (
          <li key={`${b.jail}-${b.ip}`} className="flex flex-col gap-1.5 border-b border-border py-2.5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <Copyable value={b.ip} what="IP address" className="max-w-full shrink-0 text-[12.5px] font-semibold">
                {/* A long IPv6 address wraps on a narrow phone rather than losing its end. */}
                <span className="whitespace-normal [overflow-wrap:anywhere]">{b.ip}</span>
              </Copyable>
              <span className="font-mono text-[10.5px] text-muted-foreground">{kind ? `${KIND_META[kind].label.toLowerCase()} jail` : b.jail}</span>
              <RepeatPill history={history?.get(b.ip)} />
              <StandingPill entries={standing?.get(normalIp(b.ip))} />
              <span className="ml-auto">
                <ManageBanButton ip={b.ip} ctx={{ ...ctx, heldIn: held.get(b.ip) ?? [b.jail] }} />
              </span>
            </div>
            <span className="text-[11.5px] text-muted-foreground">
              {b.at ? `since ${clock(b.at, now)}` : "start time not reported"}
              {" · "}
              {ends.iso ? `ends ${untilText(ends.iso, now)}` : "end time not reported"}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/* ------------------------------------------------------------------ */
/* Small parts                                                        */
/* ------------------------------------------------------------------ */

const CHECK_WORD: Record<CheckState, string> = {
  pass: "passed",
  fail: "failed",
  waiting: "waiting",
  na: "does not apply",
};

/** "Blocked for good" beside an address Fleet's ledger holds: green once a read-back finds it. */
function StandingPill({ entries }: { entries?: LedgerEntry[] }) {
  if (!entries || entries.length === 0) return null;
  const inForce = entries.some((e) => e.status.state === "in-force");
  return <StatusPill tone={inForce ? "ok" : "warn"}>{inForce ? "Blocked for good" : "Block recorded"}</StatusPill>;
}

function CheckIcon({ state }: { state: CheckState }) {
  const Icon = state === "pass" ? Check : state === "fail" ? X : state === "waiting" ? Clock : Minus;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-sm",
        state === "pass" && "bg-primary/10 text-primary",
        state === "fail" && "bg-danger/10 text-danger",
        state === "waiting" && "bg-warning/10 text-warning",
        state === "na" && "bg-panel-2 text-muted-foreground"
      )}
    >
      <Icon size={12} strokeWidth={2.25} />
    </span>
  );
}

/**
 * A jail's four counters, as Fail2Ban reports them (Currently/Total failed, Currently/Total banned). "Now" is
 * this moment: strikes still inside the jail's counting window, addresses banned right now. The others count
 * from when Fail2Ban last started on the server, and include bans that have since ended or been lifted.
 */
function Counters({ j }: { j: { failed_now: number | null; failed_total: number | null; banned_now: number | null; banned_total: number | null } }) {
  const n = (v: number | null) => (v === null ? "?" : String(v));
  const strikes = j.failed_now === 1 ? "strike" : "strikes";
  return (
    <span className="flex flex-wrap gap-x-4 gap-y-0.5">
      <span className="whitespace-nowrap">{`${n(j.failed_now)} ${strikes} now, ${n(j.failed_total)} since Fail2Ban started`}</span>
      <span className="whitespace-nowrap">{`${n(j.banned_now)} blocked now, ${n(j.banned_total)} since Fail2Ban started`}</span>
    </span>
  );
}

/** "2:07 PM" today, "Nov 12, 2:07 PM" otherwise, in the viewer's own time zone. */
function clock(iso: string, now: Date): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "time unknown";
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return time;
  return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${time}`;
}

function Group({ title, meta, children }: { title: string; meta?: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border pb-1.5">
        <span className="eyebrow">{title}</span>
        {meta && <span className="font-mono text-[10.5px] text-muted-foreground">{meta}</span>}
      </div>
      {children}
    </section>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return <p className="text-pretty text-[11.5px] leading-relaxed text-muted-foreground">{children}</p>;
}
