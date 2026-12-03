"use client";

import * as React from "react";
import { SlidersHorizontal } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { FilterPill } from "./filter-pill";
import { SearchInput } from "./input";
import { PopoverSheet } from "./popover-sheet";
import { rememberText, useRememberedText } from "./remembered-shape";
import { usePathname } from "next/navigation";

export type FilterOption = {
  id: string;
  label: string;
  /** How many rows it holds right now. `null` while that is not known yet: the pill keeps its place. */
  count: number | null;
};

/** One value of a facet: a second, independent row of one-tap filters (a provider, say). */
export type FacetOption = FilterOption & {
  /** Drawn in place of the label; the label is still its accessible name and tooltip. */
  icon: React.ReactNode;
};

type FilterBarProps = {
  /** What is being filtered, plural: "servers". Names the controls for screen readers. */
  noun: string;
  search?: { value: string; onChange: (value: string) => void; placeholder?: string };
  /** The questions people actually ask, one tap each. The first is "All". */
  pills?: FilterOption[];
  value?: string;
  onChange?: (id: string) => void;
  /**
   * A second set of pills after the quick filters, independent of them: tap one to show only
   * its rows, tap it again to show all. Icon-only, so each option's label names it.
   */
  facet?: { label: string; options: FacetOption[]; value: string | null; onChange: (id: string | null) => void };
  /** The rarer filters: selects and the like. They open under "More". */
  more?: React.ReactNode;
  /** How many of the rarer filters are set. Shown on the button so a hidden filter is never a surprise. */
  moreActive?: number;
  /** Puts everything back. Shown only when something is set. */
  onClear?: () => void;
  /** Anything that belongs at the end of the row (a page action). */
  children?: React.ReactNode;
  className?: string;
};

/**
 * FilterBar — the quick filters as pills with live counts, then search, then
 * "More" for the rest. On phones the pills take the first line and scroll
 * sideways; search and "More" share the line under it.
 */
export function FilterBar({ noun, search, pills, value, onChange, facet, more, moreActive = 0, onClear, children, className }: FilterBarProps) {
  const [moreOpen, setMoreOpen] = React.useState(false);
  const anchor = React.useRef<HTMLDivElement>(null);
  // The counts as the last loaded view had them, by pill. Only their width is used while loading, so a pill is as
  // wide loading as loaded and the pills after it do not move. On a full load the server draws a guess, and the
  // boot script in app/layout.tsx sets each placeholder to the remembered width before paint (data-count-hold).
  const holdKey = `${usePathname() ?? ""}:${noun}`;
  const countsKey = `fleet:counts:${holdKey}`;
  const rememberedCounts = useRememberedText(countsKey);
  const lastCounts = React.useMemo<Record<string, number>>(() => {
    try { return JSON.parse(rememberedCounts ?? "{}") ?? {}; } catch { return {}; }
  }, [rememberedCounts]);
  const countsNow = pills && pills.every((p) => p.count !== null) ? JSON.stringify(Object.fromEntries(pills.map((p) => [p.id, p.count]))) : null;
  React.useEffect(() => {
    if (!countsNow) return;
    rememberText(countsKey, countsNow);
    (window as Window & { __fleetHolds?: () => void }).__fleetHolds?.();
  }, [countsKey, countsNow]);
  const anySet = (search?.value ?? "") !== "" || (pills != null && value != null && value !== pills[0]?.id) || moreActive > 0 || facet?.value != null;

  return (
    <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-2.5", className)} data-filter-bar={noun}>
      {((pills && pills.length > 0) || facet) && (
        // From md the pills and the facet share one line. On phones the pills scroll sideways on their own line and
        // the facet takes the line under it, so it is always in view rather than past the pills' right edge.
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-2.5 max-lg:basis-full">
        {/* On phones the row runs edge to edge: -mx-5 pulls it into the page's 20px gutters and the basis adds those
            40px back, so the pills scroll under the screen's edge instead of stopping 20px short of it, while px-5
            keeps the first and last pill in line with the page. */}
        {pills && pills.length > 0 && (
        <div
          role="group"
          aria-label={`Filter ${noun}`}
          className="hide-scrollbar flex min-w-0 items-center gap-1.5 max-md:-mx-5 max-md:-my-2 max-md:basis-[calc(100%+2.5rem)] max-md:scroll-row max-md:px-5 max-md:py-2 md:flex-wrap"
        >
          {pills.map((p, i) => (
            <FilterPill key={p.id} active={p.id === value} count={p.count ?? undefined} onClick={() => onChange?.(p.id)}>
              {p.label}
              {/* The placeholder is as wide as the count, in the count's own type (one digit is 1ch in a monospace
                  face): the last count this pill showed, or a guess the first time this browser ever sees the page
                  (two digits for "All", one for the rest). */}
              {p.count === null && (
                <span
                  aria-hidden="true"
                  data-count-hold={`${holdKey}:${p.id}`}
                  className="relative inline-flex items-center overflow-hidden font-mono text-[10.5px]"
                  style={{ width: `${typeof lastCounts[p.id] === "number" ? String(lastCounts[p.id]).length : i === 0 ? 2 : 1}ch` }}
                >
                  <span className="invisible">0</span>
                  <span className="absolute inset-x-0 top-1/2 h-[9px] -translate-y-1/2 animate-pulse rounded-sm bg-current opacity-20" />
                </span>
              )}
            </FilterPill>
          ))}
        </div>
        )}
        {facet && (
          <>
            {pills && pills.length > 0 && <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-line-strong max-md:hidden" />}
            <div role="group" aria-label={`Filter ${noun} by ${facet.label}`} className="flex shrink-0 items-center gap-1.5">
              {facet.options.map((o) => (
                <FilterPill
                  key={o.id}
                  active={o.id === facet.value}
                  count={o.count ?? undefined}
                  onClick={() => facet.onChange(o.id === facet.value ? null : o.id)}
                  aria-label={o.count == null ? o.label : `${o.label}, ${o.count}`}
                  title={o.label}
                  className="px-1.5"
                >
                  {o.icon}
                </FilterPill>
              ))}
            </div>
          </>
        )}
        </div>
      )}
      {/* One line from lg, flush right. Below that it takes the line under the pills. */}
      <div className="flex min-w-0 items-center gap-2 max-lg:basis-full lg:ml-auto">
        {search && (
          <SearchInput
            type="search"
            value={search.value}
            onChange={(e) => search.onChange(e.target.value)}
            placeholder={search.placeholder ?? `Search ${noun}`}
            aria-label={search.placeholder ?? `Search ${noun}`}
            wrapperClassName="min-w-0 max-md:flex-1 md:w-[260px]"
          />
        )}
        {more != null && (
          <div ref={anchor} className="relative shrink-0">
            <Button aria-haspopup="dialog" aria-expanded={moreOpen} onClick={() => setMoreOpen((o) => !o)}>
              <SlidersHorizontal size={13} strokeWidth={1.75} aria-hidden="true" />
              More
              {moreActive > 0 && (
                <span className="rounded-sm bg-foreground px-1 font-mono text-[10px] leading-[1.5] text-background">
                  {moreActive}
                  <span className="sr-only"> set</span>
                </span>
              )}
            </Button>
            <PopoverSheet open={moreOpen} onClose={() => setMoreOpen(false)} anchorRef={anchor} label={`More filters for ${noun}`} className="w-[300px]">
              <div className="flex flex-col gap-3.5 p-4">
                <div className="rulehead">More filters</div>
                {more}
              </div>
            </PopoverSheet>
          </div>
        )}
        {/* From lg it appears left of the search, in the free space, so the search and "More" stay where they are. */}
        {onClear && anySet && (
          <button type="button" onClick={onClear} className="eyebrow touch-hit shrink-0 px-1 text-muted-foreground underline-offset-4 hover:text-foreground hover:underline lg:order-first">
            Clear
          </button>
        )}
      </div>
      {children != null && <div className="ml-auto flex shrink-0 items-center gap-2">{children}</div>}
    </div>
  );
}

/** A labeled control inside the "More" panel. */
export function FilterField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="eyebrow text-faint">{label}</span>
      {children}
    </label>
  );
}
