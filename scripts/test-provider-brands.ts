// Which provider icon a server gets (lib/provider-brands.ts, lib/server-specs.ts resolveProvider).
//   node --experimental-strip-types --no-warnings scripts/test-provider-brands.ts
// --broken runs the checks against a resolver that trusts any vendor string, and must FAIL.
import { brandNamedIn, providerBrand, providerGroup, PROVIDER_BRANDS } from "../lib/provider-brands.ts";
import { resolveProvider as real, isMeaningfulVendor } from "../lib/server-specs.ts";

const broken = process.argv.includes("--broken");
type R = typeof real;
const resolveProvider: R = broken
  ? (g, hw) => (hw?.vendor ? { label: hw.vendor, source: "detected", managedAs: g } : { label: g, source: "gridpane", managedAs: null })
  : real;

let pass = 0;
let fail = 0;
const check = (name: string, ok: boolean) => {
  if (ok) pass++;
  else {
    fail++;
    console.log("FAIL", name);
  }
};
const hw = (vendor: string | null) => ({ vendor }) as Parameters<R>[1];
const iconOf = (g: string, vendor: string | null, hints?: { name?: string; region?: string }) =>
  providerBrand(resolveProvider(g, hw(vendor), hints)).key;

// Servers like the ones a fleet has today.
check("Hetzner vendor on a custom VPS", iconOf("Custom", "Hetzner", { name: "hz-a", region: "Falkenstein" }) === "hetzner");
check("Vultr", iconOf("Vultr", "Vultr", { name: "vtr-a", region: "Amsterdam" }) === "vultr");
check("ovh-a: board maker MSI, region names OVH", iconOf("Custom", "MSI", { name: "ovh-a", region: "OVH Beauharnois QC" }) === "ovh");
check("ovh-a label reads OVH", resolveProvider("Custom", hw("MSI"), { name: "ovh-a", region: "OVH Beauharnois QC" }).label === "OVH");
check("ovh-a keeps via Custom", resolveProvider("Custom", hw("MSI"), { name: "ovh-a", region: "OVH Beauharnois QC" }).managedAs === "Custom");

// Other providers GridPane names.
check("DigitalOcean", iconOf("DigitalOcean", null) === "digitalocean");
check("Linode", iconOf("Linode", null) === "linode");
check("Akamai vendor -> Linode", iconOf("Linode", "Akamai Technologies") === "linode");
check("UpCloud", iconOf("UpCloud", "UpCloud") === "upcloud");
check("PeakFreq, no agent", iconOf("PeakFreq", null) === "peakfreq");
check("PeakFreq on Vultr metal shows Vultr", iconOf("PeakFreq", "Vultr") === "vultr");
check("custom, nothing named", iconOf("Custom", "QEMU", { name: "box7", region: "Frankfurt" }) === "custom");
check("custom with no hints", iconOf("Custom", null) === "custom");

// Never a guess.
check("board makers are not providers", ["MSI", "Supermicro", "ASUSTeK COMPUTER INC.", "Dell Inc.", "HP", "Micro-Star International Co., Ltd."].every((v) => !isMeaningfulVendor(v)));
check("real vendors still count", ["Hetzner", "Vultr", "DigitalOcean", "OVH SAS", "Linode"].every((v) => isMeaningfulVendor(v)));
check("a word inside another word is not a name", brandNamedIn("hovhannes-1") === null);
check("a name with a number counts", brandNamedIn("ovh_2") === "ovh" && brandNamedIn("vultr9") === "vultr");
check("named provider ignored when GridPane knows it", resolveProvider("Vultr", hw(null), { region: "OVH Beauharnois QC" }).label === "Vultr");
check("every brand has a color or is the neutral one", Object.values(PROVIDER_BRANDS).every((b) => b.key === "custom" ? b.hex === null : /^#[0-9A-F]{6}$/i.test(b.hex ?? "")));
check("every brand has a glyph, a monogram, or is custom", Object.values(PROVIDER_BRANDS).every((b) => b.path || b.monogram || b.key === "custom"));

// The provider filter groups servers the way their icons read.
const groupOf = (g: string, vendor: string | null, hints?: { name?: string; region?: string }) =>
  providerGroup(resolveProvider(g, hw(vendor), hints));
check("filter: ovh-a filed under OVH", groupOf("Custom", "MSI", { name: "ovh-a", region: "OVH Beauharnois QC" }).key === "ovh");
check("filter: Hetzner metal on a custom VPS is Hetzner", groupOf("Custom", "Hetzner", { name: "hz-a" }).key === "hetzner");
check("filter: PeakFreq on Vultr metal is Vultr", groupOf("PeakFreq", "Vultr").key === "vultr");
check("filter: plain custom VPS", groupOf("Custom", null).key === "custom" && groupOf("Custom", null).label === "Custom VPS");
check("filter: unbranded provider keeps its own name", groupOf("Amazon Lightsail", null).label === "Amazon Lightsail" && groupOf("Amazon Lightsail", null).key !== "custom");
check("filter: case does not split a group", groupOf("Amazon Lightsail", null).key === groupOf("amazon lightsail", null).key);

console.log(`${pass}/${pass + fail} passed`);
if (broken) {
  if (fail === 0) {
    console.log("CONTROL FAILED: a resolver that trusts any vendor passed every check");
    process.exit(1);
  }
  console.log(`control ok: the broken resolver failed ${fail} checks`);
  process.exit(0);
}
process.exit(fail ? 1 : 0);
