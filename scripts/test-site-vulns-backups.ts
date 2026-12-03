/**
 * Checks for lib/site-vulns-backups.ts.   npm run vulnsbackups:test
 *
 *   (no option)  reading GridPane's vulnerability flag and backup destinations, and how they read
 *   --controls   break a copy of the helper one way at a time; each break must be caught
 *
 * SITE_VULNS_BACKUPS_LIB points the checks at another copy (the controls use it).
 * What this guards: a missing flag shown as "none found", GridPane's ids stored with the
 * destinations, an attachment state shown as a backup result, and a state GridPane has not
 * been seen to send shown as fine.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const LIB = process.env.SITE_VULNS_BACKUPS_LIB || fileURLToPath(new URL("../lib/site-vulns-backups.ts", import.meta.url));

const swap = (from: string, to: string) => (s: string) => {
  if (!s.includes(from)) throw new Error(`a control found nothing to change: ${from.slice(0, 60)}`);
  return s.replace(from, to);
};
const BREAKS: [string, (s: string) => string][] = [
  ["a missing flag reads as false", swap('return typeof gp.wp_vulns_found === "boolean" ? gp.wp_vulns_found : null;', "return Boolean(gp.wp_vulns_found);")],
  ["a record with no list reads as an empty list", swap("if (!Array.isArray(value)) return null;", "if (!Array.isArray(value)) return [];")],
  ["an entry with no name is kept", swap("if (!name) continue;", "")],
  ["GridPane's whole entry is stored, ids and all", swap("out.push({ name, status });", "out.push({ ...e, name, status } as BackupDestination);")],
  ["the state is read from the entry, not its pivot", swap("const raw = fromGridPane ? (e.pivot as Record<string, unknown> | null | undefined)?.status : e.status;", "const raw = e.status;")],
  ["an unknown state reads as connected", swap('return { text: status, tone: "warn" };', 'return { text: "Connected", tone: "ok" };')],
  ["no state reads as connected", swap('if (status === null) return { text: "state not reported", tone: "neutral" };', 'if (status === null) return { text: "Connected", tone: "ok" };')],
  ["a flag not yet synced reads as none found", swap('return { text: "Not synced yet", tone: "neutral" };', 'return { text: "None found", tone: "ok" };')],
  ["vulnerabilities found read as fine", swap('if (flag === true) return { text: "Found", tone: "warn" };', 'if (flag === true) return { text: "Found", tone: "ok" };')],
];

if (process.argv.includes("--controls")) {
  const dir = mkdtempSync(join(tmpdir(), "site-vulns-backups-controls-"));
  let caught = 0;
  try {
    // The unbroken copy must pass first: a control "catches" anything when the baseline already fails.
    const clean = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", fileURLToPath(import.meta.url)], { encoding: "utf8" });
    if (!/(\d+) checks, 0 failed/.test(clean.stdout || "")) {
      console.log("the unbroken helper does not pass; no control can be judged");
      process.exit(1);
    }
    for (const [name, edit] of BREAKS) {
      const copy = join(dir, "site-vulns-backups.ts");
      writeFileSync(copy, edit(readFileSync(LIB, "utf8")));
      const r = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", fileURLToPath(import.meta.url)], { env: { ...process.env, SITE_VULNS_BACKUPS_LIB: copy }, encoding: "utf8" });
      const m = /(\d+) checks, (\d+) failed/.exec(r.stdout || "");
      // A run that fell over is not a catch, and neither is one that failed everything.
      const ok = !!m && Number(m[2]) > 0 && Number(m[2]) < Number(m[1]);
      if (ok) caught++;
      console.log(`  ${ok ? "caught" : "MISSED"}  ${name}  (${m ? `${m[2]} of ${m[1]} failing` : "the run did not finish: " + (r.stderr || "").trim().split("\n").pop()})`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
  console.log(`controls: ${caught} caught, ${BREAKS.length - caught} missed, of ${BREAKS.length}`);
  process.exit(caught === BREAKS.length ? 0 : 1);
}

const lib = await import(pathToFileURL(LIB).href);
let ran = 0, failed = 0;
const ok = (name: string, got: unknown, want: unknown) => {
  ran++;
  const pass = JSON.stringify(got) === JSON.stringify(want);
  if (!pass) failed++;
  console.log(`  ${pass ? "pass" : "FAIL"}  ${name}${pass ? "" : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`}`);
};

// The flag (shape as GridPane's site list and record send it).
ok("found", lib.vulnsFromRecord({ wp_vulns_found: true }), true);
ok("none found", lib.vulnsFromRecord({ wp_vulns_found: false }), false);
ok("not in the record is not 'none found'", lib.vulnsFromRecord({}), null);
ok("a quoted flag is not trusted", lib.vulnsFromRecord({ wp_vulns_found: "true" }), null);

// The destinations (shape copied from a site record, ids made up).
const record = {
  vpsServices: [
    { id: 3, name: "backblaze", pivot: { site_id: 1, service_id: 3, id: 11, status: "success", service_user_id: 21 } },
    { id: 6, name: "wasabi", pivot: { site_id: 1, service_id: 6, id: 12, status: "pending", service_user_id: 22 } },
  ],
};
ok("name and state only, no ids", lib.backupDestinationsFromRecord(record), [{ name: "backblaze", status: "success" }, { name: "wasabi", status: "pending" }]);
ok("no list in the record is 'not reported'", lib.backupDestinationsFromRecord({}), null);
ok("an empty list is a real answer: none attached", lib.backupDestinationsFromRecord({ vpsServices: [] }), []);
ok("an entry with no name is dropped", lib.backupDestinationsFromRecord({ vpsServices: [{ id: 9, pivot: { status: "success" } }] }), []);
ok("an entry with no pivot has no state", lib.backupDestinationsFromRecord({ vpsServices: [{ name: "wasabi" }] }), [{ name: "wasabi", status: null }]);

// The stored column read back.
ok("the stored list reads back", lib.readBackupDestinations([{ name: "backblaze", status: "success" }]), [{ name: "backblaze", status: "success" }]);
ok("a stored value that is not a list is 'not reported'", lib.readBackupDestinations({ name: "x" }), null);
ok("null is 'not reported'", lib.readBackupDestinations(null), null);

// Words.
ok("Backblaze's name", lib.destinationLabel("backblaze"), "Backblaze B2");
ok("Wasabi's name", lib.destinationLabel("Wasabi"), "Wasabi");
ok("a service not seen before is shown as sent", lib.destinationLabel("s3-compatible"), "s3-compatible");
ok("success is connected", lib.destinationState("success"), { text: "Connected", tone: "ok" });
ok("any other state is GridPane's word, as a warning", lib.destinationState("failed"), { text: "failed", tone: "warn" });
ok("no state is said plainly", lib.destinationState(null), { text: "state not reported", tone: "neutral" });
ok("vulnerabilities found", lib.vulnsState(true), { text: "Found", tone: "warn" });
ok("none found", lib.vulnsState(false), { text: "None found", tone: "ok" });
ok("not synced yet", lib.vulnsState(null), { text: "Not synced yet", tone: "neutral" });

console.log(`site vulnerabilities and backups: ${ran} checks, ${failed} failed`);
process.exit(failed ? 1 : 0);
