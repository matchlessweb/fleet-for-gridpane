import { Server as ServerGlyph } from "lucide-react";
import { cn } from "@/lib/utils";
import { providerBrand, type ProviderBrand } from "@/lib/provider-brands";

/**
 * The provider's mark on a tile of its brand color, white glyph: it reads the same on
 * the light and the dark theme. A server Fleet cannot place gets a neutral tile with a
 * generic server glyph. Decorative beside the provider's name; on its own (no name in
 * view) pass labelled so a screen reader hears the provider.
 */
export function ProviderIcon({
  provider,
  brand: given,
  size = 18,
  labelled = false,
  className,
}: {
  provider?: { label: string; managedAs?: string | null };
  brand?: ProviderBrand;
  size?: number;
  labelled?: boolean;
  className?: string;
}) {
  const brand = given ?? providerBrand(provider ?? { label: "" });
  const glyph = Math.round(size * (brand.scale ?? 0.62));
  const a11y = labelled ? { role: "img" as const, "aria-label": brand.name, title: brand.name } : { "aria-hidden": true as const };
  return (
    <span
      {...a11y}
      data-provider={brand.key}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-[4px]",
        brand.hex ? "text-white" : "border border-line-strong bg-panel-2 text-muted-foreground",
        className,
      )}
      style={{ width: size, height: size, ...(brand.hex ? { backgroundColor: brand.hex } : {}) }}
    >
      {brand.path ? (
        <svg viewBox="0 0 24 24" width={glyph} height={glyph} fill="currentColor" aria-hidden="true" focusable="false">
          <path d={brand.path} />
        </svg>
      ) : brand.monogram ? (
        <span className="font-mono font-bold leading-none tracking-[-0.04em]" style={{ fontSize: Math.round(size * 0.46) }}>
          {brand.monogram}
        </span>
      ) : (
        <ServerGlyph size={glyph} strokeWidth={2} aria-hidden="true" />
      )}
    </span>
  );
}
