// What a block ledger row says on every screen (lib/ip-block-status.ts).
//   node --experimental-strip-types --no-warnings scripts/test-ip-block-status.ts
// --broken runs the same checks against a status that always says "in force",
// and must FAIL: proof the checks can see a wrong answer.
import { blockStatus as real, readIpRules, normalIp, type CloudflareRead } from "../lib/ip-block-status.ts";

const broken = process.argv.includes("--broken");
const blockStatus: typeof real = broken
  ? (row) => ({ state: "in-force", tone: "ok", label: row.applied_at ? "In force since x" : "At Cloudflare" })
  : real;

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean) {
  if (ok) pass++;
  else {
    fail++;
    console.log("FAIL", name);
  }
}

const row = (layer: string, ip = "203.0.113.7", created = "2026-12-03T00:02:00Z", applied: string | null = null) => ({
  ip,
  layer,
  created_at: created,
  applied_at: applied,
});
const read = (rules: unknown, readAt: string | null = "2026-12-04T06:15:00Z"): CloudflareRead => ({
  zone: "example.com",
  readAt,
  rules: readIpRules(rules),
});

// Cloudflare
check("cf found → in force", blockStatus(row("cloudflare"), { cloudflare: read([{ ip: "203.0.113.7", mode: "block" }]) }).state === "in-force");
check("cf found, /32 in ledger → in force", blockStatus(row("cloudflare", "203.0.113.7/32"), { cloudflare: read([{ ip: "203.0.113.7", mode: "block" }]) }).state === "in-force");
check("cf found, stamped → since date", /^In force since /.test(blockStatus(row("cloudflare", "203.0.113.7", "2026-12-03T00:02:00Z", "2026-12-04T07:00:00Z"), { cloudflare: read([{ ip: "203.0.113.7", mode: "block" }]) }).label));
check("cf whitelist rule is not a block", blockStatus(row("cloudflare"), { cloudflare: read([{ ip: "203.0.113.7", mode: "whitelist" }]) }).state === "missing");
check("cf absent after the read → missing", blockStatus(row("cloudflare"), { cloudflare: read([{ ip: "198.51.100.1", mode: "block" }]) }).state === "missing");
check("cf absent, recorded after the read → waiting", blockStatus(row("cloudflare", "203.0.113.7", "2026-12-05T00:00:00Z"), { cloudflare: read([]) }).state === "waiting");
check("cf column not read → recorded", blockStatus(row("cloudflare"), { cloudflare: read(null) }).state === "recorded");
check("cf junk column → recorded", blockStatus(row("cloudflare"), { cloudflare: read("nonsense") }).state === "recorded");
check("cf no zone → recorded", blockStatus(row("cloudflare"), { cloudflare: null }).state === "recorded");
check("cf ignores the server agent", blockStatus(row("cloudflare"), { serverIps: new Set(["203.0.113.7"]), cloudflare: read([]) }).state !== "in-force");
check("IPv6 case-insensitive", blockStatus(row("cloudflare", "2001:DB8::1"), { cloudflare: read([{ ip: "2001:db8::1", mode: "block" }]) }).state === "in-force");

// UFW / nginx
check("ufw on the server → in force", blockStatus(row("ufw"), { serverIps: new Set([normalIp("203.0.113.7")]) }).state === "in-force");
check("ufw not on the server → recorded", blockStatus(row("ufw"), { serverIps: new Set() }).state === "recorded");
check("ufw no agent report → recorded", blockStatus(row("ufw"), { serverIps: null }).state === "recorded");
check("nginx on the server → in force", blockStatus(row("nginx"), { serverIps: new Set(["203.0.113.7"]) }).state === "in-force");

// readIpRules keeps only the address and mode fields it knows.
const parsed = readIpRules([{ ip: "203.0.113.7", mode: "block", kind: "permanent", notes: "secret" }, { mode: "block" }, 5]);
check("readIpRules drops junk", parsed?.length === 1);
check("readIpRules never carries a note", !JSON.stringify(parsed).includes("secret"));

console.log(`${pass}/${pass + fail} passed`);
if (broken) {
  if (fail === 0) {
    console.log("CONTROL FAILED: a status that always says in force passed every check");
    process.exit(1);
  }
  console.log(`control ok: the broken status failed ${fail} checks`);
  process.exit(0);
}
process.exit(fail ? 1 : 0);
