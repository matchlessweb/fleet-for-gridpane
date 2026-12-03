// lib/nginx-denies.ts: how the agent's nginx deny report is read on every screen.
// Run: npm run nginxdenies:test
import { deniedFor, readNginxDenies, SERVER_WIDE } from "../lib/nginx-denies.ts";

let ran = 0, failed = 0;
function t(name: string, got: unknown, want: unknown) {
  ran++;
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `: want ${JSON.stringify(want)} got ${JSON.stringify(got)}`}`);
}

const report = { "blog.example.com": ["192.0.2.10"], [SERVER_WIDE]: ["198.51.100.7"], "shop.example.org": ["203.0.113.5", 4] };

t("a site sees its own denies and the server-wide ones", deniedFor(report, "blog.example.com"), ["192.0.2.10", "198.51.100.7"]);
t("a site with none of its own still sees the server-wide ones", deniedFor(report, "other.example.net"), ["198.51.100.7"]);
t("no site: only the server-wide ones", deniedFor(report, null), ["198.51.100.7"]);
t("one site's denies never count for another", deniedFor(report, "shop.example.org").includes("192.0.2.10"), false);
t("a non-string entry is dropped", readNginxDenies(report)["shop.example.org"], ["203.0.113.5"]);
t("an old report with no server-wide key", deniedFor({ "blog.example.com": ["192.0.2.10"] }, "blog.example.com"), ["192.0.2.10"]);
for (const bad of [null, undefined, [], "x", 3]) t(`an unexpected shape (${JSON.stringify(bad)}) reads as none`, deniedFor(bad as never, "blog.example.com"), []);

console.log(`\n${ran - failed}/${ran} passed`);
process.exit(failed ? 1 : 0);
