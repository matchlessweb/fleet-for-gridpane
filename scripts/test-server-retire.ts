/**
 * Checks for lib/server-retire.ts and both syncs that use it.   npm run serverretire:test
 *
 *   (no option)  when a stored server may be removed, what goes with it, and both syncs run
 *                whole against a stand-in GridPane and database
 *   --controls   break a copy of the code one way at a time; each break must be caught
 *
 * RETIRE_ROOT points the checks at another copy of the files (the controls use it).
 * What this guards: a server removed on a list that was cut short, came from another account
 * or still shows sites on it; a retired fleet refused for ever because it is most of the
 * fleet; rows left behind in tables no link reaches; a refusal counted as no error.
 * No network: every request the syncs make is answered in this process.
 */
import { spawnSync } from "node:child_process";
import { build } from "esbuild";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const ROOT = process.env.RETIRE_ROOT || REPO;
const LIB = "lib/server-retire.ts";
const ROUTE = "app/api/backups/sync-remote/route.ts";
const CLI = "scripts/sync-gridpane.ts";

const BREAKS: [string, string, string, string][] = [
  ["a list cut short counts as complete", LIB, "if (!list || list.items.length !== list.total) return false;\n  return new Set(list.items.map((i) => Number(i.id))).size === list.total;", "if (!list || list.total === null) return false;\n  return new Set(list.items.map((i) => Number(i.id))).size === list.items.length;"],
  ["a list longer than GridPane's count counts as complete", LIB, "list.items.length !== list.total", "false"],
  ["a list with an id twice counts as complete", LIB, ".size === list.total;", ".size >= 0;"],
  ["a list whose count GridPane does not give counts as complete", LIB, "  if (!list || list", "  if (list && list.total === null) return true;\n  if (!list || list"],
  ["the server list is not checked for completeness", LIB, "if (!listIsComplete(servers))", "if (false)"],
  ["the site list is not checked for completeness", LIB, "if (!listIsComplete(sites))", "if (false)"],
  ["an empty site list is accepted", LIB, "if (!sites || sites.items.length === 0)", "if (!sites)"],
  ["another account's answer is accepted", LIB, "if (gone.length === input.storedServers.length)", "if (false)"],
  ["a site GridPane still lists on the server is ignored", LIB, "if (upstream > 0)", "if (upstream > 99)"],
  ["a site Fleet still stores on the server is ignored", LIB, "else if (stored > 0)", "else if (stored > 99)"],
  ["a site that does not say its server is ignored", LIB, "if (on === null) return none(", "if (on === null) continue; if (false) return none("],
  ["too many stored sites to check is ignored", LIB, "if (input.storedSiteServers.length >= STORED_ROWS_LIMIT)", "if (false)"],
  ["most of the fleet is refused again", LIB, "  const listedSiteServers: number[] = [];", "  if (gone.length > input.storedServers.length * 0.2) return none(\"too many\");\n  const listedSiteServers: number[] = [];"],
  ["an unlinked table is left out", LIB, "  \"fail2ban_events\",\n", ""],
  ["the server's record goes before its rows", LIB, "  if (ids.length === 0) return null;\n", "  if (ids.length === 0) return null;\n  await db.from(\"servers\").delete().in(\"id\", ids);\n"],
  ["a failed table does not stop the removal", LIB, "if (error) return `${table}: ${error.message}`;", "if (error) continue;"],
  ["nothing to remove still deletes", LIB, "if (ids.length === 0) return null;", ""],
  ["the app's sync does not count a refusal", ROUTE, "if (refused) {\n                    errorCount++;", "if (refused) {"],
  ["the app's sync does not remove anything", ROUTE, "const failedAt = await retireServers(supabase as unknown as RetireDb, plan.retire);", "const failedAt = null;"],
  ["the app's sync ignores a failed removal", ROUTE, "if (failedAt) throw new SyncFailure(`Servers", "if (false) throw new SyncFailure(`Servers"],
  ["the app's sync does not give the sites stored on them", ROUTE, "storedSiteServers: (onThem ?? []).map((r) => Number(r.server_id)),", "storedSiteServers: [],"],
  ["the app's sync does not keep GridPane's count", ROUTE, "listTotals.set(typeName, listTotal(json));", ""],
  ["the command-line sync does not count a refusal", CLI, "        refusals++;\n", ""],
  ["the command-line sync does not remove anything", CLI, "const failedAt = await retireServers(supabase as unknown as RetireDb, plan.retire);", "const failedAt = null;"],
  // No control for the sites stored on them here: before it gets that far, the command-line
  // sync stops unless the sites stored are as many as GridPane lists.
];

if (process.argv.includes("--controls")) {
  let caught = 0;
  for (const [name, file, from, to] of BREAKS) {
    const dir = mkdtempSync(join(tmpdir(), "server-retire-controls-"));
    try {
      for (const d of ["lib", "app/api/backups/sync-remote", "scripts", "supabase"]) cpSync(join(REPO, d), join(dir, d), { recursive: true });
      symlinkSync(join(REPO, "node_modules"), join(dir, "node_modules"));
      const text = readFileSync(join(dir, file), "utf8");
      if (!text.includes(from)) throw new Error(`a control found nothing to change: ${from.slice(0, 70)}`);
      writeFileSync(join(dir, file), text.replace(from, () => to));
      const r = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", fileURLToPath(import.meta.url)], { env: { ...process.env, RETIRE_ROOT: dir }, encoding: "utf8" });
      const m = /(\d+) checks, (\d+) failed/.exec(r.stdout || "");
      // A run that fell over is not a catch, and neither is one that failed everything.
      const ok = !!m && Number(m[2]) > 0 && Number(m[2]) < Number(m[1]);
      if (ok) caught++;
      console.log(`  ${ok ? "caught" : "MISSED"}  ${name}  (${m ? `${m[2]} of ${m[1]} failing` : "the run did not finish: " + (r.stderr || "").trim().split("\n").slice(-3).join(" ")})`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  console.log(`controls: ${caught} caught, ${BREAKS.length - caught} missed, of ${BREAKS.length}`);
  process.exit(caught === BREAKS.length ? 0 : 1);
}

const lib = (await import(pathToFileURL(join(ROOT, LIB)).href)) as typeof import("../lib/server-retire.ts");

let ran = 0;
let failed = 0;
function ok(name: string, got: unknown, want: unknown) {
  ran++;
  const pass = JSON.stringify(got) === JSON.stringify(want);
  if (!pass) failed++;
  console.log(`  ${pass ? "ok  " : "FAIL"}  ${name}${pass ? "" : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`}`);
}

console.log("When a stored server may be removed");
{
  const servers = (...ids: number[]) => ({ items: ids.map((id) => ({ id })), total: ids.length as number | null });
  const sites = (...on: unknown[]) => ({ items: on.map((s, i) => ({ id: 100 + i, server_id: s })), total: on.length as number | null });
  const plan = lib.planRetirement;
  const base = { storedServers: [1, 2, 3], servers: servers(1), sites: sites(1, 1), storedSiteServers: [] as number[] };
  ok("gone from both lists, nothing stored on it: removed, however much of the fleet that is", plan(base), { retire: [2, 3], kept: [], blocked: null });
  ok("nothing gone: nothing said", plan({ ...base, servers: servers(1, 2, 3) }), { retire: [], kept: [], blocked: null });
  ok("ids that come as text are the same ids", plan({ ...base, servers: { items: [{ id: "1" }], total: 1 }, sites: sites("1") }).retire, [2, 3]);
  ok("a site GridPane still lists on it keeps it", plan({ ...base, sites: sites(1, 2, "2") }), { retire: [3], kept: [{ id: 2, why: "GridPane still lists 2 site(s) on it" }], blocked: null });
  ok("the same when the site names its server the other way", plan({ ...base, sites: { items: [{ id: 9, server: { id: 2 } }], total: 1 } }).retire, [3]);
  ok("a site Fleet still stores on it keeps it", plan({ ...base, storedSiteServers: [3] }), { retire: [2], kept: [{ id: 3, why: "Fleet still stores 1 site(s) on it" }], blocked: null });
  const stops = (name: string, over: Partial<typeof base> | Record<string, unknown>, why: RegExp) => {
    const p = plan({ ...base, ...over } as typeof base);
    ok(name, [p.retire, p.kept, why.test(p.blocked ?? "")], [[], [], true]);
  };
  stops("no server list: none", { servers: null }, /server list came back empty/);
  stops("an empty server list: none", { servers: servers() }, /server list came back empty/);
  stops("a server list shorter than GridPane's count: none", { servers: { items: [{ id: 1 }], total: 3 } }, /server list is not complete/);
  stops("a server list without GridPane's count: none", { servers: { items: [{ id: 1 }], total: null } }, /server list is not complete/);
  stops("a server list with one id twice: none", { servers: { items: [{ id: 1 }, { id: 1 }], total: 2 } }, /server list is not complete/);
  stops("a server list longer than GridPane's count: none", { servers: { items: [{ id: 1 }, { id: 1 }], total: 1 } }, /server list is not complete/);
  stops("no site list: none", { sites: null }, /site list came back empty/);
  stops("an empty site list: none", { sites: sites() }, /site list came back empty/);
  stops("a site list shorter than GridPane's count: none", { sites: { ...sites(1), total: 2 } }, /site list is not complete/);
  stops("a site list without GridPane's count: none", { sites: { ...sites(1), total: null } }, /site list is not complete/);
  stops("a site whose server is not said: none", { sites: sites(1, null) }, /does not say which server site 101 is on/);
  stops("none of the stored servers listed (another account): none", { servers: servers(7, 8) }, /lists none of the stored servers/);
  stops("as many stored sites as one answer holds: none", { storedSiteServers: Array(lib.STORED_ROWS_LIMIT).fill(99) }, /too many stored sites/);
  const names = new Map([[2, "alpha"]]);
  ok("nothing to say: no message", lib.refusal(plan(base), names), null);
  ok("a kept server is named, with why", lib.refusal({ retire: [], kept: [{ id: 2, why: "W" }, { id: 5, why: "V" }], blocked: null }, names), "Kept 2 server(s) GridPane no longer lists: alpha (W), 5 (V).");
  ok("a block says no server was removed", lib.refusal({ retire: [], kept: [], blocked: "Because." }, names), "No server was removed. Because.");
  ok("GridPane's count, where it is today", lib.listTotal({ data: [], meta: { total: 8 } }), 8);
  ok("and where a plain page has it", [lib.listTotal({ total: "8" }), lib.listTotal({ data: { data: [], total: 8 } })], [8, 8]);
  ok("no count, or not a count: none", [{}, null, { meta: { total: "" } }, { meta: { total: -1 } }, { meta: { total: 1.5 } }, { meta: { total: "x" } }].map((j) => lib.listTotal(j)), [null, null, null, null, null, null]);
}

console.log("What goes with a server");
{
  const calls: string[] = [];
  const db = (failOn = "") => ({ from: (t: string) => ({ delete: () => ({ in: (c: string, ids: number[]) => { calls.push(`${t}.${c}=${ids}`); return Promise.resolve({ error: t === failOn ? { message: "no" } : null }); } }) }) });
  ok("no servers: no calls", [await lib.retireServers(db(), []), calls.length], [null, 0]);
  ok("every table, then the server", [await lib.retireServers(db(), [2, 3]), calls.at(-1), calls.length, calls[0]], [null, "servers.id=2,3", lib.RETIRE_CALLS, "server_agent_secrets.server_id=2,3"]);
  ok("the server's record goes once, and last", calls.filter((c) => c.startsWith("servers.")).length, 1);
  calls.length = 0;
  ok("a table that fails stops it, with the server's record still there", [await lib.retireServers(db("server_hardware"), [2]), calls.some((c) => c.startsWith("servers."))], ["server_hardware: no", false]);
  ok("a server that cannot be removed is said", await lib.retireServers(db("servers"), [2]), "servers: no");

  type Table = { name: string; columns: { name: string }[]; constraints: { def: string }[] };
  const tables = (JSON.parse(readFileSync(join(ROOT, "supabase/schema.snapshot.json"), "utf8")) as { tables: Table[] }).tables.filter((t) => t.columns.some((c) => c.name === "server_id"));
  const linked = tables.filter((t) => t.constraints.some((c) => /^FOREIGN KEY \(server_id\) REFERENCES servers\(id\) ON DELETE CASCADE/.test(c.def))).map((t) => t.name);
  ok("control: the schema has both kinds of table", [linked.length > 2, tables.length - linked.length > 2], [true, true]);
  ok("every table with a server_id is linked or on the list, and none is both", [...lib.UNLINKED_TABLES].sort(), tables.map((t) => t.name).filter((n) => !linked.includes(n)).sort());
}

// ── Both syncs, whole ──────────────────────────────────────────────────────
// The real files, bundled, with every request answered here. A child process runs
// each sync, so its globals (fetch, timers, exit) are its own.
type World = { gpServers: unknown[]; gpSites: Record<string, unknown>[]; serverTotal?: number; storedServers: { id: number; label: string }[]; storedSites: Record<string, unknown>[]; failDelete?: string };
const HARNESS = `
import { readFileSync } from "node:fs";
const world = JSON.parse(readFileSync(process.env.WORLD, "utf8"));
const deletes = [], closes = [], strange = [];
const J = (b, s = 200, h = {}) => new Response(s === 204 ? null : JSON.stringify(b), { status: s, headers: { "content-type": "application/json", ...h } });
const page = (items, total) => J({ data: items, meta: { current_page: 1, last_page: 1, per_page: 100, total: total ?? items.length } }, 200, { "x-ratelimit-endpoint-remaining": "9" });
const sites = new Map(world.storedSites.map((s) => [s.id, s]));
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url ?? input);
  const method = init.method || "GET";
  if (url.hostname === "my.gridpane.com") {
    const path = url.pathname.replace("/oauth/api/v1/", "");
    if (path === "server") return page(world.gpServers, world.serverTotal);
    if (path === "site") return page(world.gpSites);
    if (path === "domain") return page([]);
    const id = /^site\\/(\\d+)/.exec(path);
    if (id) return J({ data: { id: Number(id[1]), schedule_backups: [] } }, 200, { "x-ratelimit-endpoint-remaining": "9" });
  }
  if (url.hostname === "db.example.test") {
    const t = url.pathname.replace("/rest/v1/", "");
    const inList = (c) => (url.searchParams.get(c) || "").match(/^in\\.\\((.*)\\)$/)?.[1].split(",").map(Number) ?? null;
    if (method === "DELETE") {
      deletes.push(t + ":" + [...url.searchParams].map(([k, v]) => k + "=" + v).join("&"));
      if (t === world.failDelete) return J({ message: "refused here" }, 500);
      if (t === "sites") for (const id of inList("id") ?? []) sites.delete(id);
      return J(null, 204);
    }
    if (t === "sync_runs") {
      const body = init.body ? JSON.parse(init.body) : null;
      if (method === "PATCH" && body?.status) closes.push({ status: body.status, errors: body.errors ?? null, message: body.message ?? null });
      const row = { id: "r1", status: "running", phase: "starting", started_at: new Date().toISOString(), heartbeat_at: new Date().toISOString(), ...body };
      const one = /vnd\\.pgrst\\.object/.test(new Headers(init.headers).get("accept") || "");
      return method === "GET" ? J(one ? row : []) : J(one ? row : [row], method === "POST" ? 201 : 200);
    }
    if (t === "servers" && method === "GET") return J(world.storedServers);
    if (t === "sites") {
      if (method === "POST") { for (const s of [].concat(JSON.parse(init.body))) sites.set(s.id, { ...sites.get(s.id), ...s }); return J(null, 201); }
      if (method === "HEAD") return new Response(null, { status: 200, headers: { "content-range": "0-0/" + sites.size } });
      const on = inList("server_id");
      const rows = [...sites.values()].filter((s) => !on || on.includes(Number(s.server_id)));
      if (method === "GET") return J(rows, 200, { "content-range": "0-" + rows.length + "/" + rows.length });
    }
    return J([], method === "POST" ? 201 : 200);
  }
  strange.push(method + " " + url.origin + url.pathname);
  return J({ message: "not expected" }, 500);
};
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (f, ms, ...a) => realTimeout(f, 0, ...a);
globalThis.__result = (extra) => process.stdout.write("\\nRESULT " + JSON.stringify({ deletes, closes, strange, ...extra }) + "\\n");
`;
const out = mkdtempSync(join(tmpdir(), "server-retire-"));
try {
  mkdirSync(join(out, "stub"), { recursive: true });
  const stub = (name: string, text: string) => { const p = join(out, "stub", name); writeFileSync(p, text); return p; };
  const guard = stub("guard.mjs", "export const refuseUnlessStrong = async () => null; export const getPatchstackProtection = async () => null; export const screenPatchstackResponse = async (r) => r;");
  const bundle = async (entry: string, to: string) => build({
    entryPoints: [join(ROOT, entry)], outfile: join(out, to), bundle: true, platform: "node", format: "esm", target: "node22", logLevel: "silent",
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    plugins: [{ name: "here", setup(b) {
      b.onResolve({ filter: /(api-guard|patchstack\.next)$/ }, () => ({ path: guard }));
      b.onResolve({ filter: /^@\/lib\// }, (a) => ({ path: join(ROOT, a.path.replace("@/", "") + ".ts") }));
    } }],
  });
  await bundle(ROUTE, "route.mjs");
  await bundle(CLI, "cli.mjs");
  writeFileSync(join(out, "harness.mjs"), HARNESS);
  writeFileSync(join(out, "run-app.mjs"), `import "./harness.mjs";
const { POST } = await import("./route.mjs");
const res = await POST(new Request("https://fleet.example.test/api/backups/sync-remote", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
const steps = (await res.text()).split("\\n").filter(Boolean).map((l) => JSON.parse(l));
globalThis.__result({ steps });
process.exit(0);`);
  writeFileSync(join(out, "run-cli.mjs"), `import "./harness.mjs";
const lines = []; for (const k of ["log", "warn", "error"]) console[k] = (...a) => lines.push(a.join(" "));
process.on("exit", () => globalThis.__result({ lines }));
await import("./cli.mjs");`);
  type Result = { deletes: string[]; closes: { status: string; errors: number | null; message: string | null }[]; strange: string[]; steps?: { type: string; msg?: string; errorCount?: number; errors?: number; pruned?: number }[]; lines?: string[] };
  const run = (which: "app" | "cli", world: World): Result => {
    const file = join(out, "world.json");
    writeFileSync(file, JSON.stringify(world));
    const r = spawnSync(process.execPath, ["--no-warnings", join(out, `run-${which}.mjs`)], {
      cwd: out, encoding: "utf8", timeout: 60_000,
      env: { NODE_ENV: "test", PATH: process.env.PATH, WORLD: file, NEXT_PUBLIC_SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test-key", GRIDPANE_API_TOKEN: "test-token" },
    });
    const line = (r.stdout || "").split("\n").find((l) => l.startsWith("RESULT "));
    if (!line) throw new Error(`the ${which} sync did not finish: ${(r.stderr || r.stdout || "").slice(-400)}`);
    return JSON.parse(line.slice(7)) as Result;
  };
  const site = (id: number, server_id: number) => ({ id, server_id, url: `site${id}.example.test` });
  const stored = [1, 2, 3, 4].map((id) => ({ id, label: `server-${id}` }));
  // Three of four servers retired; the sites that were on them have moved to server 1.
  const moved: World = { gpServers: [{ id: 1, label: "server-1" }], gpSites: [site(11, 1), site(12, 1), site(13, 1)], storedServers: stored, storedSites: [site(11, 1), site(12, 1), site(13, 1), site(2, 2)] };
  for (const which of ["app", "cli"] as const) {
    const label = which === "app" ? "The app's sync" : "The command-line sync";
    console.log(label);
    const said = (r: Result) => which === "app" ? (r.steps ?? []).map((s) => s.msg ?? "").join("\n") : (r.lines ?? []).join("\n");
    const serverDeletes = (r: Result) => r.deletes.filter((d) => d.startsWith("servers:"));

    let r = run(which, moved);
    ok("asks nothing outside GridPane and the database", r.strange, []);
    ok("three of four servers, gone from both lists, are removed", serverDeletes(r), ["servers:id=in.(2,3,4)"]);
    ok("with every unlinked table's rows first", r.deletes.filter((d) => d.includes("server_id=in.(2,3,4)")).map((d) => d.split(":")[0]), [...lib.UNLINKED_TABLES]);
    ok("and after the moved site's old record", r.deletes[0], "sites:id=in.(2)");
    ok("they are named", said(r).includes("Removed 3 server(s) GridPane no longer has: server-2, server-3, server-4."), true);
    ok("the record closes as complete, no errors", [r.closes.at(-1)?.status, r.closes.at(-1)?.errors], ["complete", 0]);
    if (which === "app") ok("and the summary counts them", (r.steps ?? []).find((s) => s.type === "complete")?.pruned, 4);

    // GridPane's server list is cut short: three are missing from it, and their sites are still listed.
    r = run(which, { ...moved, serverTotal: 4, gpSites: [...moved.gpSites, site(2, 2)] });
    ok("a server list cut short removes nothing", r.deletes.filter((d) => !d.startsWith("backup_schedules")), []);
    ok("says why", said(r).includes("No server was removed. GridPane's server list is not complete"), true);
    ok("and counts as an error in the record", [r.closes.at(-1)?.status, r.closes.at(-1)?.errors], ["partial", 1]);
    if (which === "app") ok("and on screen", (r.steps ?? []).some((s) => s.type === "progress" && s.errors === 1) && (r.steps ?? []).find((s) => s.type === "complete")?.errorCount, 1);

    r = run(which, { ...moved, gpSites: [...moved.gpSites, site(2, 2)] });
    ok("a server GridPane still lists a site on is kept, and the rest go", [serverDeletes(r), said(r).includes("server-2 (GridPane still lists 1 site(s) on it)")], [["servers:id=in.(3,4)"], true]);

    r = run(which, { ...moved, failDelete: "server_hardware" });
    ok("a removal that fails fails the sync, and the servers' records stay", [r.closes.at(-1)?.status, serverDeletes(r)], ["failed", []]);

    r = run(which, { ...moved, storedServers: stored.slice(0, 1) });
    ok("control: nothing retired, nothing removed but the old site record", r.deletes.filter((d) => !d.startsWith("backup_schedules")), ["sites:id=in.(2)"]);
  }
  // Old site records the app's site guard would not remove: their servers stay, or the link would delete them.
  const many = run("app", { ...moved, gpSites: [site(11, 1)], storedSites: [site(11, 1), site(2, 2), site(3, 3), site(5, 2)] });
  ok("app: while most stored sites are refused, the servers they are on stay", [many.deletes.filter((d) => !d.startsWith("backup_schedules")).map((d) => d.split(":")[0]).filter((t) => t === "sites").length, many.deletes.filter((d) => d.startsWith("servers:"))], [0, ["servers:id=in.(4)"]]);
  ok("app: and both refusals are counted", (many.steps ?? []).find((s) => s.type === "complete")?.errorCount, 2);
} finally {
  rmSync(out, { recursive: true, force: true });
}

console.log(`${ran} checks, ${failed} failed`);
process.exit(failed ? 1 : 0);
