/**
 * Checks for lib/fleet-folder.ts.   npm run fleetfolder:test
 *
 *   (no option)  the folder a person types, and the Setup commands made to run in it
 *   --controls   break a copy of the helper one way at a time; each break must be caught
 *
 * FLEET_FOLDER_LIB points the checks at another copy (the controls use it).
 * What this guards: a folder the shell would split, expand or end early, "~" quoted so it
 * no longer means home, and a multi-line command whose later lines run outside the folder.
 * The quoting is also checked by a real shell (/bin/sh), not only by comparing text.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const LIB = process.env.FLEET_FOLDER_LIB || fileURLToPath(new URL("../lib/fleet-folder.ts", import.meta.url));

const swap = (from: string, to: string) => (s: string) => {
  if (!s.includes(from)) throw new Error(`a control found nothing to change: ${from.slice(0, 60)}`);
  return s.replace(from, to);
};
const BREAKS: [string, (s: string) => string][] = [
  ["a ' inside the folder is not escaped", swap("s.replace(/'/g, `'\\\\''`)", "s")],
  ["the folder goes in double quotes, where $ and ` expand", swap("const quote = (s: string) => `'${s.replace(/'/g, `'\\\\''`)}'`;", "const quote = (s: string) => `\"${s}\"`;")],
  ["~/ is quoted whole and stops meaning home", swap("if (folder.startsWith(\"~/\")) return `~/${quote(folder.slice(2))}`;", "")],
  ["a line break is accepted", swap("if (!f || /[\\n\\r\\0]/.test(f)) return null;", "if (!f) return null;")],
  ["a relative folder is accepted", swap("if (!(f.startsWith(\"/\") || f === \"~\" || f.startsWith(\"~/\"))) return null;", "")],
  ["surrounding quotes are kept", swap("f = f.slice(1, -1).trim();", "f = f;")],
  ["a multi-line command gets && on its first line only", swap("return command.includes(\"\\n\") ? `${cd}\\n${command}` : `${cd} && ${command}`;", "return `${cd} && ${command}`;")],
  ["a single line runs even when cd fails", swap(": `${cd} && ${command}`;", ": `${cd}; ${command}`;")],
  ["the trailing slash is kept", swap("while (f.length > 1 && f.endsWith(\"/\") && f !== \"~/\") f = f.slice(0, -1);", "")],
];

if (process.argv.includes("--controls")) {
  const dir = mkdtempSync(join(tmpdir(), "fleet-folder-controls-"));
  let caught = 0;
  try {
    const clean = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", fileURLToPath(import.meta.url)], { encoding: "utf8" });
    if (!/(\d+) checks, 0 failed/.test(clean.stdout || "")) {
      console.log("the unbroken helper does not pass; no control can be judged");
      process.exit(1);
    }
    for (const [name, edit] of BREAKS) {
      const copy = join(dir, "fleet-folder.ts");
      writeFileSync(copy, edit(readFileSync(LIB, "utf8")));
      const r = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", fileURLToPath(import.meta.url)], { env: { ...process.env, FLEET_FOLDER_LIB: copy }, encoding: "utf8" });
      const m = /(\d+) checks, (\d+) failed/.exec(r.stdout || "");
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

// What a person types.
ok("a full path", lib.cleanFolder("/Users/alex/Projects/My Fleet"), "/Users/alex/Projects/My Fleet");
ok("spaces around it go", lib.cleanFolder("  /srv/fleet  "), "/srv/fleet");
ok("a trailing slash goes", lib.cleanFolder("/srv/fleet/"), "/srv/fleet");
ok("the root folder stays", lib.cleanFolder("/"), "/");
ok("Finder's Copy as Pathname in quotes", lib.cleanFolder("'/Users/alex/My Fleet'"), "/Users/alex/My Fleet");
ok("double quotes too", lib.cleanFolder('"/Users/alex/My Fleet"'), "/Users/alex/My Fleet");
ok("from home", lib.cleanFolder("~/Projects/fleet"), "~/Projects/fleet");
ok("home itself", lib.cleanFolder("~/"), "~");
ok("a relative folder is refused", lib.cleanFolder("Projects/fleet"), null);
ok("a line break is refused", lib.cleanFolder("/srv/fleet\nrm -rf ~"), null);
ok("empty is no folder", lib.cleanFolder("   "), null);

// The command it gives.
ok("one line: cd, then the command, only if cd worked", lib.inFolder("/srv/fleet", "npm run sync:status -- --watch"), "cd '/srv/fleet' && npm run sync:status -- --watch");
ok("a space is safe in single quotes", lib.inFolder("/Users/alex/Projects/My Fleet", "npm run sync"), "cd '/Users/alex/Projects/My Fleet' && npm run sync");
ok("a ' is closed, escaped and reopened", lib.inFolder("/srv/alex's fleet", "npm run sync"), "cd '/srv/alex'\\''s fleet' && npm run sync");
ok("~ stays outside the quotes", lib.inFolder("~/Projects/My Fleet", "npm run sync"), "cd ~/'Projects/My Fleet' && npm run sync");
ok("several lines: cd on a line of its own", lib.inFolder("/srv/fleet", "bash a.sh\nbash b.sh"), "cd '/srv/fleet'\nbash a.sh\nbash b.sh");
ok("no folder: the command as it was", lib.inFolder(null, "npm run sync"), "npm run sync");

// A real shell agrees: each awkward folder is entered, and nothing in its name runs.
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleet-folder-shell-")));
try {
  for (const name of ["plain", "with space", "alex's fleet", "$(touch PWNED)", "`touch PWNED2`", "semi;colon && x", "star*"]) {
    const dir = join(base, name);
    mkdirSync(dir, { recursive: true });
    const r = spawnSync("/bin/sh", ["-c", lib.inFolder(lib.cleanFolder(dir), "pwd")], { cwd: base, encoding: "utf8" });
    const pwned = spawnSync("/bin/sh", ["-c", "ls PWNED PWNED2 2>/dev/null"], { cwd: base, encoding: "utf8" }).stdout.trim();
    ok(`the shell enters ${JSON.stringify(name)} and runs nothing from its name`, { pwd: r.stdout.trim(), pwned }, { pwd: dir, pwned: "" });
  }
  const multi = spawnSync("/bin/sh", ["-c", lib.inFolder(lib.cleanFolder(join(base, "with space")), "pwd\npwd")], { cwd: base, encoding: "utf8" });
  ok("every line of a multi-line command runs in the folder", multi.stdout.trim().split("\n"), [join(base, "with space"), join(base, "with space")]);
  const missing = spawnSync("/bin/sh", ["-c", lib.inFolder("/no/such/fleet", "echo RAN")], { cwd: base, encoding: "utf8" });
  ok("a folder that is not there stops a one-line command", missing.stdout.includes("RAN"), false);
} finally { rmSync(base, { recursive: true, force: true }); }

console.log(`fleet folder: ${ran} checks, ${failed} failed`);
process.exit(failed ? 1 : 0);
