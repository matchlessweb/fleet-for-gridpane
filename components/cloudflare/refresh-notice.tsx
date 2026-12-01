import Link from "next/link";
import { Callout, Copyable } from "@/components/ui";
import { formatRunDate, formatRunTime, tie } from "@/lib/cloudflare-waf";
import { allExplained, heldChange, heldReason, type HeldZone, type RefreshNotice } from "@/lib/waf-refresh";

const when = (iso: string) => `${formatRunDate(iso)}, ${formatRunTime(iso)}`;

function HeldList({ held }: { held: HeldZone[] }) {
  return (
    <ul data-waf-held className="mt-2.5 flex flex-col gap-2 border-l-2 border-warning/50 pl-3">
      {held.map((h) => (
        <li key={h.zone} data-waf-held-zone={h.zone} className="text-pretty">
          <span className="font-semibold text-foreground [overflow-wrap:anywhere]">{h.zone}</span>
          <span className="block">{tie(`${heldChange(h)} ${heldReason(h, when)}`)}</span>
        </li>
      ))}
    </ul>
  );
}

function Command({ value }: { value: string }) {
  return (
    <Copyable value={value} what="command" className="mt-1.5 flex text-[11.5px]">
      {value}
    </Copyable>
  );
}

/**
 * Why the inventory on screen is not newer: the daily refresh is on hold, is
 * failing, or has stopped reporting. `compact` is for a site or zone panel: the
 * headline and a link to the WAF page, which has the rest.
 */
export function RefreshNoticeCallout({
  notice,
  shown,
  compact = false,
}: {
  notice: RefreshNotice;
  /** When the inventory on screen was written. */
  shown: string;
  compact?: boolean;
}) {
  const { kind, latest, since, runs, quiet } = notice;
  const held = latest.held;
  const n = held.length;
  const title =
    kind === "held"
      ? "The daily refresh is on hold"
      : kind === "failed"
        ? "The daily refresh is failing"
        : "The daily refresh has gone quiet";
  const lately = runs > 1 && since ? `Its last ${runs} runs, since ${formatRunDate(since)}, loaded nothing. ` : "";
  const stopped = quiet ? ` It last reported on ${when(latest.finished_at)}.` : "";

  if (compact) {
    return (
      <Callout tone="warning" dense data-waf-refresh={kind} title={title}>
        {`This is the inventory from ${formatRunDate(shown)}. `}
        <Link
          href="/firewall/cloudflare"
          className="font-medium text-foreground underline decoration-primary decoration-[1.5px] underline-offset-[3px] hover:decoration-2"
        >
          See why
        </Link>
      </Callout>
    );
  }

  return (
    <Callout tone="warning" data-waf-refresh={kind} title={title}>
      {kind === "held" ? (
        <>
          <p>
            {tie(
              `${lately}${n === 1 ? "One zone" : `${n} zones`} changed in a way the job does not accept without a person, so this page still shows ${formatRunDate(shown)}.${stopped}`
            )}
          </p>
          <HeldList held={held} />
          <p className="mt-2.5">
            {tie(
              allExplained(held)
                ? `If you expected ${n === 1 ? "this" : "all of these"}, load the held run:`
                : `Check anything you do not recognize in Cloudflare first. If ${n === 1 ? "it is" : "all of these are"} expected, load the held run:`
            )}
          </p>
          {latest.accept_command ? (
            <Command value={latest.accept_command} />
          ) : (
            <p className="mt-1.5">{tie("Run npm run waf:ingest with that run’s folder, on the machine that runs the job.")}</p>
          )}
        </>
      ) : kind === "failed" ? (
        <>
          <p>
            {tie(`${lately}This page still shows ${formatRunDate(shown)}.${stopped} The last reason:`)}
          </p>
          <p data-waf-refresh-reason className="mt-1.5 border-l-2 border-warning/50 pl-3 font-mono text-[11.5px] text-foreground [overflow-wrap:anywhere]">
            {latest.reason ?? "No reason was recorded."}
          </p>
          <p className="mt-2.5">{tie("The job’s last log lines, on the machine that runs it:")}</p>
          <Command value="bash scripts/install-waf-refresh.sh --status" />
        </>
      ) : (
        <>
          <p>
            {tie(
              `It last reported on ${when(latest.finished_at)}. The machine that runs it may be off or asleep, or the job may have been removed. To look, and to run it now:`
            )}
          </p>
          <Command value="bash scripts/install-waf-refresh.sh --status" />
          <Command value="npm run waf:refresh" />
        </>
      )}
    </Callout>
  );
}
