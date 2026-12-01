/**
 * Checks for components/ui/overlay-bus.ts.   npm run overlay:test
 *
 *   (no option)  one overlay at a time, and Back and Forward close the one that is open
 *   --controls   break a copy of the bus one way at a time; each break must be caught
 *
 * OVERLAY_BUS_LIB points the checks at another copy (the controls use it).
 * What this guards: a menu left open over a page that Back has changed, and a listener left behind.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const LIB = process.env.OVERLAY_BUS_LIB || join(ROOT, "components/ui/overlay-bus.ts");

const BREAKS: [string, string, string][] = [
  ["Back closes nothing", 'window.addEventListener("popstate", onHistory)', "void 0"],
  ["the listener is never removed", 'window.removeEventListener("popstate", onHistory)', "void 0"],
  ["a listener of its own for every claim", 'window.addEventListener("popstate", onHistory)', 'window.addEventListener("popstate", () => onHistory())'],
  ["the overlay's own way to close on Back is ignored", "(currentOnHistory ?? current)?.()", "current?.()"],
  ["the last overlay's way to close on Back is kept", "currentOnHistory = closeOnHistory;", "currentOnHistory = closeOnHistory ?? currentOnHistory;"],
  ["opening one leaves the last one open", "if (current && current !== close) current();", ""],
  ["an overlay already replaced can release the new one", "if (current === close) hold(null);", "hold(null);"],
  ["Back drops the claim of one that refuses to close", "const onHistory = () => (currentOnHistory ?? current)?.();", "const onHistory = () => { (currentOnHistory ?? current)?.(); hold(null); };"],
  ["focus is taken from what has it", "if ((!now || now === document.body) && el?.isConnected)", "if (el?.isConnected)"],
  ["focus goes to something that has left the page", "&& el?.isConnected) el.focus", "&& el) el.focus"],
];

if (process.argv.includes("--controls")) {
  const dir = mkdtempSync(join(tmpdir(), "overlay-controls-"));
  const copy = join(dir, "overlay-bus.ts"), source = readFileSync(LIB, "utf8");
  const run = (text: string) => {
    writeFileSync(copy, text);
    return spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", fileURLToPath(import.meta.url)], { env: { ...process.env, OVERLAY_BUS_LIB: copy }, encoding: "utf8" });
  };
  let caught = 0;
  try {
    for (const [name, from, to] of BREAKS) {
      if (!source.includes(from)) { console.log(`  MISSED  ${name} (the control found nothing to change)`); continue; }
      const r = run(source.replace(from, () => to));
      const hit = r.status === 1 && /FAIL/.test(r.stdout);
      if (hit) caught++;
      console.log(`  ${hit ? "caught" : "MISSED"}  ${name}`);
    }
    // The unbroken copy passes, so it is the break that fails, not the copying.
    if (run(source).status !== 0) { console.log("  the unbroken copy FAILS"); caught = -1; }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log(`controls: ${caught} caught, ${BREAKS.length - caught} missed, of ${BREAKS.length}`);
  process.exit(caught === BREAKS.length ? 0 : 1);
}

// Just enough of a browser: a window that counts its listeners, and a document with a focus.
const listeners = new Set<() => void>();
const body = {}, page = { activeElement: body as unknown, body };
Object.assign(globalThis, {
  window: { addEventListener: (t: string, f: () => void) => t === "popstate" && listeners.add(f), removeEventListener: (t: string, f: () => void) => t === "popstate" && listeners.delete(f) },
  document: page,
});
const back = () => [...listeners].forEach((f) => f());
const { claimOverlay, releaseOverlay, closeCurrentOverlay, refocusIfLost } = (await import(pathToFileURL(LIB).href)) as typeof import("../components/ui/overlay-bus");

let ran = 0, failed = 0;
const ok = (name: string, got: unknown, want: unknown) => {
  ran++;
  if (JSON.stringify(got) !== JSON.stringify(want)) { failed++; console.log(`  FAIL  ${name}: got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`); }
};
/** An overlay that counts its closes and, unless told to refuse, gives up its claim as React would. */
const overlay = (refuses = false) => {
  const o = { closed: 0, close: () => { o.closed++; if (!refuses) releaseOverlay(o.close); } };
  return o;
};

ok("nothing is listened for while nothing is open", listeners.size, 0);
back();
const a = overlay();
claimOverlay(a.close);
ok("an open overlay listens once", listeners.size, 1);
claimOverlay(a.close);
ok("claiming again does not close it, or listen twice", [a.closed, listeners.size], [0, 1]);
back();
ok("Back closes it, and the listener goes", [a.closed, listeners.size], [1, 0]);
back();
ok("Back with nothing open does nothing", a.closed, 1);

const b = overlay(), c = overlay();
claimOverlay(b.close);
claimOverlay(c.close);
ok("opening one closes the other", [b.closed, c.closed, listeners.size], [1, 0, 1]);
releaseOverlay(b.close);
ok("the one that was replaced cannot release the new one", listeners.size, 1);
back();
ok("Back closes only the one that is open", [b.closed, c.closed, listeners.size], [1, 1, 0]);

const d = overlay();
let told = 0;
claimOverlay(d.close, () => { told++; d.close(); });
back();
ok("an overlay can be told it was Back", [told, d.closed], [1, 1]);
const e = overlay(), f = overlay();
claimOverlay(e.close, () => { told++; e.close(); });
claimOverlay(f.close);
ok("being replaced is not Back", [told, e.closed], [1, 1]);
back();
ok("the next overlay does not inherit that", [told, f.closed], [1, 1]);

const busy = overlay(true), next = overlay();
claimOverlay(busy.close);
back();
back();
ok("one that refuses to close is asked again", [busy.closed, listeners.size], [2, 1]);
claimOverlay(next.close);
ok("and still gives way to the next", busy.closed, 3);
closeCurrentOverlay();
ok("closing the current one closes it and stops listening", [next.closed, listeners.size], [1, 0]);

let focused = 0;
const trigger = (isConnected: boolean) => ({ isConnected, focus: () => { focused++; } }) as unknown as HTMLElement;
refocusIfLost(trigger(true));
ok("lost focus goes back to the trigger", focused, 1);
refocusIfLost(trigger(false));
refocusIfLost(null);
ok("not to a trigger that has left the page", focused, 1);
page.activeElement = {};
refocusIfLost(trigger(true));
ok("not when something else has it", focused, 1);

console.log(`overlay bus: ${ran} checks, ${failed} failed`);
process.exit(failed ? 1 : 0);
