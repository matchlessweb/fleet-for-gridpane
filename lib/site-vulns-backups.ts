/**
 * Two things GridPane reports about a site that Fleet shows read-only: its WordPress
 * vulnerability flag and the remote backup destinations attached to it. Shared by both
 * syncs and the site pages; it has no imports, so plain Node can load it
 * (scripts/sync-gridpane.ts does).
 *
 * What GridPane's API gives (probed 2026-12-02):
 *  - `wp_vulns_found`, a boolean, in the site list and in each site's record. GridPane's
 *    app shows it as "WordPress vulnerabilities found" and lists them under Security,
 *    Vulnerability Scanning. The API has the flag only: not which plugin, not how bad.
 *  - `vpsServices`, only in a site's own record (`/site/{id}`): the destinations remote
 *    backups go to, each with the state of its attachment to the site in `pivot.status`
 *    ("success" on every one seen so far). It is not a backup run: GridPane's API has no
 *    record of backup runs (docs/parked-features.md, "Backup History").
 */

export type BackupDestination = {
  /** GridPane's name for the service, as sent: "backblaze", "wasabi", ... */
  name: string;
  /** GridPane's state for the attachment, as sent, or null when it sent none. */
  status: string | null;
};

export type Tone = "ok" | "warn" | "neutral";

/** GridPane's flag, or null when the record does not carry it as a boolean. */
export function vulnsFromRecord(gp: Record<string, unknown>): boolean | null {
  return typeof gp.wp_vulns_found === "boolean" ? gp.wp_vulns_found : null;
}

/**
 * The destinations in a site's record. null when the record has no list at all (a reply in
 * another shape, or GridPane's site LIST, which leaves it out); [] when the list is empty,
 * which is a real answer: no remote destination is attached. Only the name and the state are
 * kept, never GridPane's account or link ids.
 */
export function backupDestinationsFromRecord(gp: Record<string, unknown>): BackupDestination[] | null {
  return readBackupDestinations(gp.vpsServices, true);
}

/**
 * The stored column read back. The database holds JSON, so it is checked again here: an entry
 * with no name is dropped rather than shown as a blank row, and anything that is not a list
 * reads as "not reported".
 */
export function readBackupDestinations(value: unknown, fromGridPane = false): BackupDestination[] | null {
  if (!Array.isArray(value)) return null;
  const out: BackupDestination[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const name = typeof e.name === "string" ? e.name.trim() : "";
    if (!name) continue;
    const raw = fromGridPane ? (e.pivot as Record<string, unknown> | null | undefined)?.status : e.status;
    const status = typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null;
    out.push({ name, status });
  }
  return out;
}

const DESTINATION_LABEL: Record<string, string> = {
  backblaze: "Backblaze B2",
  wasabi: "Wasabi",
};

/** The name to show. One GridPane has not been seen to use is shown as it sent it. */
export function destinationLabel(name: string): string {
  return DESTINATION_LABEL[name.toLowerCase()] ?? name;
}

/** "success" is the only state seen; any other is shown as GridPane worded it, as a warning. */
export function destinationState(status: string | null): { text: string; tone: Tone } {
  if (status === null) return { text: "state not reported", tone: "neutral" };
  if (status.toLowerCase() === "success") return { text: "Connected", tone: "ok" };
  return { text: status, tone: "warn" };
}

/** How the vulnerability flag reads on the site pages. */
export function vulnsState(flag: boolean | null | undefined): { text: string; tone: Tone } {
  if (flag === true) return { text: "Found", tone: "warn" };
  if (flag === false) return { text: "None found", tone: "ok" };
  return { text: "Not synced yet", tone: "neutral" };
}

/** Where GridPane lists the findings. Its API does not; there is no link to the page either. */
export const VULNS_WHERE = "GridPane lists them under Security, Vulnerability Scanning.";
