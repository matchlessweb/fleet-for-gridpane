/**
 * Checks for lib/paced-changes.ts and cronFor in lib/backup-schedules.ts.   npm run schedules:test
 *
 *   (no option)  a pretend GridPane that takes two changes a minute, and the cron lines
 *   --controls   break a copy one way at a time; each break must be caught
 *
 * Calls nothing and waits for nothing: the clock is a number.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const LIB = process.env.PACED_LIB || join(ROOT, "lib");
const PACED = "paced-changes.ts", CRON = "backup-schedules.ts";

const BREAKS: [string, string, string, string][] = [
  ["no gap between changes", PACED, "if (i > 0) {", "if (false) {"],
  ["a refusal is never retried", PACED, "tries < MAX_TRIES", "tries < 1"],
  ["a refusal is retried for ever", PACED, "tries < MAX_TRIES", "tries < 50"],
  ["every failure is retried", PACED, "outcome.status === 429 &&", ""],
  ["GridPane's own wait is ignored", PACED, "outcome.retryAfter ? outcome.retryAfter + 1 : REFUSED_WAIT_SECONDS", "REFUSED_WAIT_SECONDS"],
  ["a turned-away request does not stop the run", PACED, "if (outcome.stop) break;", ""],
  ["the site that stays is sent", PACED, "return !now ||", "return true ||"],
  ["a new day alone is not a move", PACED, " || !same(p.day, now.day)", ""],
  ["a nonsense wait is believed", PACED, "seconds <= 300", "seconds <= 9e9"],
  ["an hourly cron line is always at :00", CRON, "`${n(s.minute)} * * * *`", "`0 * * * *`"],
];

if (process.argv.includes("--controls")) {
  const dir = mkdtempSync(join(tmpdir(), "paced-controls-"));
  let caught = 0;
  try {
    writeFileSync(join(dir, "package.json"), '{"type":"module"}');
    for (const [name, file, from, to] of BREAKS) {
      for (const f of [PACED, CRON]) cpSync(join(ROOT, "lib", f), join(dir, f));
      const text = readFileSync(join(dir, file), "utf8");
      if (!text.includes(from)) throw new Error(`a control found nothing to change: ${from}`);
      writeFileSync(join(dir, file), text.replace(from, to));
      const r = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", fileURLToPath(import.meta.url)], { env: { ...process.env, PACED_LIB: dir }, encoding: "utf8" });
      const m = /(\d+) checks, (\d+) failed/.exec(r.stdout || "");
      const ok = !!m && Number(m[2]) > 0 && Number(m[2]) < Number(m[1]);
      if (ok) caught++;
      console.log(`  ${ok ? "caught" : "MISSED"}  ${name}  (${m ? `${m[2]} of ${m[1]} failing` : "the run did not finish"})`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log(`paced changes controls: ${caught} of ${BREAKS.length} caught`);
  process.exit(caught === BREAKS.length ? 0 : 1);
}

const { sendPaced, onlyMoves, retryAfterSeconds, MAX_TRIES } = await import(pathToFileURL(join(LIB, PACED)).href);
const { cronFor, generatePlan } = await import(pathToFileURL(join(LIB, CRON)).href);

let ran = 0, failed = 0;
const check = (name: string, ok: boolean) => { ran++; if (!ok) failed++; console.log(`  ${ok ? "ok  " : "FAIL"} ${name}`); };

/** Takes two changes in any 60 seconds, as measured on 2026-12-22; `used` are earlier ones. */
function gridpane(used: number[] = [], retryAfter: number | null = null) {
  const g = {
    now: 0, sends: 0, refusals: 0, waits: [] as number[], taken: [...used],
    wait: async (s: number) => { g.waits.push(s); g.now += s; },
    send: async () => {
      g.sends++; g.now += 4;
      if (g.taken.filter((t) => g.now - t < 60).length >= 2) { g.refusals++; return { ok: false, status: 429, retryAfter }; }
      g.taken.push(g.now);
      return { ok: true };
    },
  };
  return g;
}

{
  const g = gridpane();
  const r = await sendPaced([1, 2, 3, 4, 5], g);
  check("five changes all land", r.length === 5 && r.every((x: { outcome: { ok: boolean } }) => x.outcome.ok));
  check("none of them was refused", g.refusals === 0);
  check("four waits for five changes", g.waits.length === 4);
}
{
  const g = gridpane([-1, 0]);
  const r = await sendPaced([1], g);
  check("a change refused after an earlier run lands on a retry", r[0].outcome.ok && g.refusals === 1);
}
{
  const g = gridpane([-1, 0], 58);
  await sendPaced([1], g);
  check("it waits as long as GridPane asks, plus a second", g.waits[0] === 59);
}
{
  let sends = 0;
  const r = await sendPaced([1], { wait: async () => {}, send: async () => { sends++; return { ok: false, status: 429 }; } });
  check(`it gives up after ${MAX_TRIES} tries and says it failed`, sends === MAX_TRIES && !r[0].outcome.ok);
}
{
  const seen: number[] = [];
  const r = await sendPaced([1, 2], { wait: async () => {}, send: async (c: number) => { seen.push(c); return c === 1 ? { ok: false, status: 422 } : { ok: true }; } });
  check("another refusal is not retried, and the next change still goes", seen.join() === "1,2" && !r[0].outcome.ok && r[1].outcome.ok);
}
{
  let sends = 0;
  const r = await sendPaced([1, 2, 3], { wait: async () => {}, send: async () => { sends++; return { ok: false, stop: true, status: 403 }; } });
  check("a turned-away request stops the run", sends === 1 && r.length === 1);
}
{
  const rows = [1, 2, 3].map((id) => ({ id, bup_schedule: "hourly", hour: null, minute: "00", day: null }));
  check("the site that keeps its slot is not sent", onlyMoves(generatePlan(10, rows), rows).map((p: { id: number }) => p.id).join() === "2,3");
  check('"5" and "05" are the same time', onlyMoves([{ id: 1, hour: "05", minute: "05", day: "0" }], [{ id: 1, hour: "5", minute: "5", day: "0" }]).length === 0);
  check("a new day alone is a move", onlyMoves([{ id: 1, hour: "05", minute: "05", day: "1" }], [{ id: 1, hour: "05", minute: "05", day: "0" }]).length === 1);
}
check("a wait in seconds is read", retryAfterSeconds(null, "45") === 45);
check("a missing, zero, dated or huge wait is not", [null, "", "0", "Wed, 23 Dec 2026 00:00:00 GMT", "1766450000"].every((v) => retryAfterSeconds(v) === null));

check("hourly runs at its own minute", cronFor({ bup_schedule: "hourly", hour: null, minute: "35" }) === "35 * * * *");
check("hourly at :00", cronFor({ bup_schedule: "hourly", hour: null, minute: "00" }) === "0 * * * *");
check("daily", cronFor({ bup_schedule: "daily", hour: "23", minute: "10" }) === "10 23 * * *");
check("weekly", cronFor({ bup_schedule: "weekly", hour: "01", minute: "20", day: "0" }) === "20 1 * * 0");

console.log(`paced changes: ${ran} checks, ${failed} failed`);
process.exit(failed ? 1 : 0);
