// Infrastructure providers and their marks, for the icon beside a server.
//
// Glyphs: Simple Icons 16.35.0 (https://simpleicons.org), CC0-1.0, 24x24 viewBox; colors are
// Simple Icons' brand hex. Linode is shown with the Akamai mark: Akamai bought Linode and its
// cloud now carries Akamai's brand. PeakFreq (GridPane's own provisioning) is GridPane's own
// mark from its dashboard (my.gridpane.com/img/peakfreq.svg, a PNG in an SVG), traced to a path,
// in its blue. A server Fleet cannot place gets a generic server glyph.

export type ProviderBrandKey =
  | "hetzner"
  | "vultr"
  | "ovh"
  | "digitalocean"
  | "linode"
  | "upcloud"
  | "peakfreq"
  | "custom";

export type ProviderBrand = {
  key: ProviderBrandKey;
  /** The name shown beside the icon. */
  name: string;
  /** Tile color, #rrggbb. Null: the neutral tile of a server Fleet cannot place. */
  hex: string | null;
  /** A 24x24 single-path glyph, or null for a monogram / the generic server glyph. */
  path: string | null;
  monogram?: string;
  /** Glyph size as a share of the tile; a wide, thin mark needs more of it to read. Default 0.62. */
  scale?: number;
  /** Lowercase words that name it, in a vendor string, GridPane's provider or a server's name. */
  names: readonly string[];
};

export const PROVIDER_BRANDS: Record<ProviderBrandKey, ProviderBrand> = {
  hetzner: {
    key: "hetzner",
    name: "Hetzner",
    hex: "#D50C2D",
    path: "M0 0v24h24V0H0zm4.602 4.025h2.244c.509 0 .716.215.716.717v5.64h8.883v-5.64c0-.509.215-.717.717-.717h2.229c.5 0 .71.23.724.717v14.516c0 .509-.215.717-.717.717h-2.23c-.51 0-.717-.215-.717-.717v-5.735H7.562v5.735c0 .516-.215.717-.716.717H4.602c-.51 0-.717-.208-.717-.717V4.742c0-.509.207-.717.717-.717z",
    names: ["hetzner"],
  },
  vultr: {
    key: "vultr",
    name: "Vultr",
    hex: "#007BFC",
    path: "M8.36 2.172A1.194 1.194 0 007.348 1.6H1.2A1.2 1.2 0 000 2.8a1.211 1.211 0 00.182.64l11.6 18.4a1.206 1.206 0 002.035 0l3.075-4.874a1.229 1.229 0 00.182-.64 1.211 1.211 0 00-.182-.642zm10.349 8.68a1.206 1.206 0 002.035 0L21.8 9.178l2.017-3.2a1.211 1.211 0 00.183-.64 1.229 1.229 0 00-.183-.64l-1.6-2.526a1.206 1.206 0 00-1.016-.571h-6.148a1.2 1.2 0 00-1.201 1.2 1.143 1.143 0 00.188.64z",
    names: ["vultr"],
  },
  ovh: {
    key: "ovh",
    name: "OVH",
    hex: "#123F6D",
    path: "M19.881 10.095l2.563-4.45C23.434 7.389 24 9.404 24 11.555c0 2.88-1.017 5.523-2.71 7.594h-6.62l2.04-3.541h-2.696l3.176-5.513h2.691zm-2.32-5.243L9.333 19.14l.003.009H2.709C1.014 17.077 0 14.435 0 11.555c0-2.152.57-4.17 1.561-5.918L5.855 13.1 10.6 4.852h6.961z",
    names: ["ovh", "ovhcloud"],
  },
  digitalocean: {
    key: "digitalocean",
    name: "DigitalOcean",
    hex: "#0080FF",
    path: "M12.04 0C5.408-.02.005 5.37.005 11.992h4.638c0-4.923 4.882-8.731 10.064-6.855a6.95 6.95 0 014.147 4.148c1.889 5.177-1.924 10.055-6.84 10.064v-4.61H7.391v4.623h4.61V24c7.86 0 13.967-7.588 11.397-15.83-1.115-3.59-3.985-6.446-7.575-7.575A12.8 12.8 0 0012.039 0zM7.39 19.362H3.828v3.564H7.39zm-3.563 0v-2.978H.85v2.978z",
    names: ["digitalocean", "digital ocean"],
  },
  linode: {
    key: "linode",
    name: "Linode",
    hex: "#0096D6",
    path: "M13.0548 0C6.384 0 .961 5.3802.961 12.0078.961 18.6354 6.3698 24 13.0548 24c.6168 0 .6454-.3572.0859-.5293-4.9349-1.5063-8.5352-6.069-8.5352-11.4629 0-5.4656 3.6725-10.0706 8.6934-11.5195C13.8153.3448 13.6716 0 13.0548 0Zm2.3242 1.8223c-5.2648 0-9.5254 4.2606-9.5254 9.5254 0 1.2193.2285 2.3818.6445 3.4433.1722.459.4454.4584.4024.0137-.0287-.3156-.0567-.6447-.0567-.9746 0-5.2648 4.2606-9.5254 9.5254-9.5254 4.9779 0 6.4698 2.2235 6.6563 2.08.2008-.1577-1.808-4.5624-7.6465-4.5624zm.4687 4.0703c-1.8622.0592-3.651.7168-5.1035 1.8554-.2582.2009-.1567.3284.1445.1993 2.4675-1.076 5.5812-1.1046 8.6368-.043 2.0514.7173 3.2413 1.7364 3.3418 1.6934.1578-.0718-1.1915-2.2226-3.6446-3.1407-1.1135-.4196-2.2576-.6-3.375-.5644z",
    names: ["linode", "akamai"],
  },
  upcloud: {
    key: "upcloud",
    name: "UpCloud",
    scale: 0.92,
    hex: "#7B00FF",
    path: "M22.1155 12.9964a1.8845 1.8845 0 110 3.769H8.6643V11.87h.888v4.0072h12.5849a1.0078 1.0078 0 00.9964-.9964 1.0317 1.0317 0 00-1.0397-.9964H10.397v-.888zm-8.6859-5.7617H8.6643v1.9927h.888V8.1011h3.899a1.0078 1.0078 0 01.9964.9964 1.0653 1.0653 0 01-1.018 1.0397H1.8845a1.8845 1.8845 0 100 3.769h5.8917v-.8881H1.8845a.9964.9964 0 010-1.9928h11.5668a1.8999 1.8999 0 001.8844-1.8845 1.9375 1.9375 0 00-1.9061-1.9061z",
    names: ["upcloud"],
  },
  peakfreq: {
    key: "peakfreq",
    name: "PeakFreq",
    hex: "#3579F4",
    path: "M10.83 5.73L11.17 5.73L11.3 5.87L11.37 5.87L11.4 5.97L11.93 6.5L11.93 6.57L12.4 7.03L12.4 7.1L12.8 7.5L12.8 7.57L14.03 8.93L14.1 8.93L14.47 8.57L14.47 8.5L15.7 7.13L15.83 7.07L16.17 7.07L16.3 7.13L16.8 7.7L16.8 7.77L17.47 8.57L17.47 8.63L17.67 8.83L17.67 8.9L17.87 9.1L18.07 9.43L18.33 9.7L18.33 9.77L18.8 10.3L18.8 10.37L19 10.57L19.2 10.9L19.47 11.17L19.47 11.23L19.67 11.43L19.67 11.5L19.87 11.7L20.07 12.03L20.33 12.3L20.33 12.37L20.53 12.57L20.53 12.63L20.73 12.83L20.73 12.9L20.93 13.1L20.93 13.17L21.13 13.37L21.33 13.7L22.07 14.57L22.07 14.63L22.27 14.83L22.27 14.9L22.47 15.1L22.47 15.17L22.67 15.37L22.67 15.43L22.87 15.63L23.07 15.97L23.33 16.23L23.33 16.3L23.93 17.03L24 17.17L23.93 17.3L23.63 17.33L23.57 17.27L23.43 17.27L23.37 17.2L23.23 17.2L23.17 17.13L23.03 17.13L22.97 17.07L22.83 17.07L22.37 16.87L22.17 16.87L21.9 16.73L21.7 16.73L21.43 16.6L20.9 16.53L20.83 16.47L20.3 16.4L20.23 16.33L19.9 16.33L19.83 16.27L19.43 16.27L19.37 16.2L16.7 16.2L16.63 16.27L16.1 16.27L16.03 16.33L15.63 16.33L15.57 16.4L15.23 16.4L15.17 16.47L14.57 16.53L14.5 16.6L14.3 16.6L14.23 16.67L14.03 16.67L13.97 16.73L13.23 16.87L12.97 17L12.77 17L12.5 17.13L12.3 17.13L11.83 17.33L11.37 17.4L11.1 17.53L10.9 17.53L10.83 17.6L10.63 17.6L10.57 17.67L10.37 17.67L10.3 17.73L10.03 17.73L9.97 17.8L9.77 17.8L9.7 17.87L9.43 17.87L9.37 17.93L9.03 17.93L8.97 18L8.7 18L8.63 18.07L8.17 18.07L8.1 18.13L6.9 18.2L6.83 18.27L5.77 18.27L5.7 18.2L5.17 18.2L5.1 18.13L4.5 18.13L4.43 18.07L4.1 18.07L4.03 18L3.77 18L3.7 17.93L3.5 17.93L3.43 17.87L3.23 17.87L3.17 17.8L2.97 17.8L2.9 17.73L2.37 17.6L2.03 17.4L1.9 17.4L1.1 17L0.97 16.87L0.77 16.8L0.17 16.33L0.1 16.33L0 16.17L0.07 16.03L0.53 15.57L0.53 15.5L0.87 15.17L0.87 15.1L2.6 13.17L2.6 13.1L3.4 12.23L3.4 12.17L3.8 11.77L3.8 11.7L3.93 11.63L3.93 11.57L4.33 11.17L4.33 11.1L4.83 10.6L4.97 10.53L5.23 10.53L5.3 10.6L5.7 10.67L6.17 10.87L6.5 10.87L7.33 9.9L7.33 9.83L7.6 9.57L7.6 9.5L7.93 9.17L7.93 9.1L8.27 8.77L8.27 8.7L8.6 8.37L8.6 8.3L8.93 7.97L8.93 7.9L9.53 7.23L9.53 7.17L9.87 6.83L9.87 6.77L10.13 6.5L10.13 6.43L10.53 6.03L10.53 5.97ZM10.9 7L10.67 7.23L10.27 7.9L10.07 8.1L9.53 8.97L9.33 9.17L8.93 9.83L8.73 10.03L8.2 10.9L7.73 11.5L7.73 11.63L8.53 12.37L8.53 12.57L8.43 12.67L8.3 12.67L8.03 12.53L7.83 12.53L7.37 12.33L7.17 12.33L7.1 12.27L6.97 12.27L6.5 12.07L6.3 12.07L5.83 11.87L5.63 11.87L5.37 11.73L2.07 15.7L2.07 15.77L2.3 16L2.37 16L2.7 16.27L2.9 16.33L3.07 16.17L3.07 16.1L3.8 15.37L3.8 15.3L3.9 15.27L3.93 15.17L4.37 14.73L4.5 14.73L4.6 14.83L4.6 15.03L4.33 15.57L4.33 15.7L4.07 16.17L4.07 16.3L3.87 16.63L3.97 16.8L4.1 16.8L4.17 16.87L4.43 16.87L4.5 16.93L5.03 16.93L5.1 17L7.3 17L7.37 16.93L8.17 16.93L8.23 16.87L8.63 16.87L8.7 16.8L9.03 16.8L9.1 16.73L9.43 16.73L9.5 16.67L10.1 16.6L10.17 16.53L10.37 16.53L10.63 16.4L10.83 16.4L10.9 16.33L11.63 16.2L11.9 16.07L12.37 16L12.63 15.87L12.83 15.87L13.1 15.73L13.3 15.73L13.37 15.67L14.1 15.53L14.33 15.37L14.13 14.97L14 14.83L13.8 14.37L13.67 14.23L13.4 13.63L13.27 13.5L13.07 13.03L12.93 12.9L12.93 12.7L13.03 12.6L13.17 12.6L15.7 15.2L15.83 15.2L15.9 15.13L17.8 15.1ZM16.17 8.4L15.13 9.57L14.93 9.9L15.2 10.17L15.4 10.5L15.8 10.9L15.8 10.97L16.07 11.23L16.07 11.3L16.4 11.63L16.4 11.7L16.67 11.97L16.67 12.03L17 12.37L17 12.43L17.33 12.77L17.33 12.83L17.6 13.1L17.6 13.17L18.27 13.9L18.27 13.97L18.53 14.23L18.53 14.3L19.17 15L19.3 15L19.57 15.13L19.77 15.13L19.83 15.2L20.03 15.2L20.1 15.27L20.3 15.27L20.37 15.33L20.57 15.33L21.7 15.8L21.73 15.63L21.6 15.5L21.6 15.43L21.33 15.17L21.33 15.1L21.13 14.9L20.93 14.57L20.67 14.3L20.67 14.23L20.47 14.03L20.27 13.7L20 13.43L20 13.37L19.8 13.17L19.8 13.1L19.6 12.9L19.4 12.57L19.13 12.3L19.13 12.23L18.93 12.03L18.73 11.7L18.47 11.43L18.47 11.37L18.27 11.17L18.07 10.83L17.8 10.57L17.8 10.5L17.6 10.3L17.4 9.97L17.13 9.7L17.13 9.63ZM17.3 17L18.83 17L18.9 17.07L19.57 17.07L19.63 17.13L20.03 17.13L20.1 17.2L20.37 17.2L20.43 17.27L20.97 17.33L21.23 17.47L21.63 17.53L21.83 17.67L21.97 17.67L22.43 17.87L22.47 18.03L22.37 18.13L22.17 18.13L22.1 18.07L22.03 18.13L13.3 18.13L13.2 18.03L13.23 17.87L13.5 17.73L13.7 17.73L13.77 17.67L14.1 17.6L14.17 17.53L14.37 17.53L14.43 17.47L14.63 17.47L14.7 17.4L14.9 17.4L14.97 17.33L15.23 17.33L15.3 17.27L15.57 17.27L15.63 17.2L16.5 17.13L16.57 17.07L17.23 17.07Z",
    scale: 0.88,
    names: ["peakfreq", "peak freq", "peakfreak"],
  },
  custom: { key: "custom", name: "Custom VPS", hex: null, path: null, names: ["custom"] },
};

const ORDER: ProviderBrandKey[] = ["hetzner", "vultr", "ovh", "digitalocean", "linode", "upcloud", "peakfreq"];

/**
 * The provider a piece of text names, as a whole word ("OVH Beauharnois QC", "ovh_2"), or null.
 * A trailing number counts as part of a server's name ("vultr9"); letters do not ("hovhannes").
 */
export function brandNamedIn(text: string | null | undefined): ProviderBrandKey | null {
  const t = (text ?? "").toLowerCase();
  if (!t) return null;
  for (const key of ORDER) {
    for (const name of PROVIDER_BRANDS[key].names) {
      const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`(^|[^a-z0-9])${esc}(?![a-z])`).test(t)) return key;
    }
  }
  return null;
}

/** The brand for a resolved provider: who runs the metal first, then GridPane's own name. */
export function providerBrand(provider: { label: string; managedAs?: string | null }): ProviderBrand {
  const key = brandNamedIn(provider.label) ?? brandNamedIn(provider.managedAs) ?? "custom";
  return PROVIDER_BRANDS[key];
}

/**
 * The group a server falls in for the Servers page's provider filter: the same brand its
 * icon shows (so a custom VPS whose region names OVH is filed under OVH), and otherwise
 * the provider's own name, so a provider with no tile still gets an option of its own.
 */
export function providerGroup(provider: { label: string; managedAs?: string | null }): { key: string; label: string } {
  const brand = providerBrand(provider);
  if (brand.key !== "custom") return { key: brand.key, label: brand.name };
  const label = provider.label.trim();
  if (!label || label.toLowerCase() === "custom") return { key: "custom", label: brand.name };
  return { key: `other:${label.toLowerCase()}`, label };
}
