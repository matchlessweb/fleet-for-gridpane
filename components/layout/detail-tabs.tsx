"use client";

import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { StatusCell, StatusStrip, Tab, Tabs } from "@/components/ui";
import { viewHref, type DetailTab, type Report } from "@/lib/detail-tabs";

/** A plain click swaps the tab in place. Any other click (a new tab, a new window) is left to the link. */
function openInPlace(e: MouseEvent<HTMLAnchorElement>, href: string, here: boolean) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  if (!here) window.history.pushState(null, "", href);
}

/**
 * The tab row on a page about one thing (a server, a site). The shared Tabs
 * row, with three additions:
 *
 *  - A plain click changes only the address (`?view=`), with no request: Next
 *    ties `history.pushState` to `useSearchParams`, so the page re-renders with
 *    the header, the live data and anything typed still in place. Each tab is
 *    still a link, so a new tab, a bookmark and Back work.
 *  - It sticks under the masthead. Changing tab from far down a long one puts
 *    the next one's top just under the row; otherwise nothing moves.
 *  - On a phone too narrow for the row, the edge with more behind it fades.
 */
export function DetailTabs<K extends string>({
  id,
  label,
  tabs,
  view,
  reports = {},
}: {
  /** Stable name for this kind of page, for the sliding underline. */
  id: string;
  /** Accessible name of the row. */
  label: string;
  tabs: readonly DetailTab<K>[];
  view: K;
  /** What each tab's report says: one that needs a look puts a dot on its tab. */
  reports?: Partial<Record<K, Report>>;
}) {
  const pathname = usePathname() ?? "";
  const topRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });

  // Not on the first render: an address that names a tab opens at the page's top.
  const shown = useRef(view);
  useLayoutEffect(() => {
    if (shown.current === view) return;
    shown.current = view;
    const scroller = document.getElementById("main-scroll-container");
    if (!scroller || !topRef.current) return;
    const past = topRef.current.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    if (past < 0) scroller.scrollTop += past;
    // What had the focus may have gone with the tab it was in (a strip cell, a row in a report). The tab
    // that is now open is the place to carry on from, and says what opened.
    const focused = document.activeElement;
    if (!focused || focused === document.body || focused.closest("[hidden]")) {
      rowRef.current?.querySelector<HTMLElement>(`[data-tab-key="${CSS.escape(view)}"]`)?.focus({ preventScroll: true });
    }
  }, [view]);

  useEffect(() => {
    const nav = rowRef.current?.querySelector("nav");
    if (!nav) return;
    const look = () => {
      const left = nav.scrollLeft > 1;
      const right = nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1;
      setMore((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
    };
    look();
    nav.addEventListener("scroll", look, { passive: true });
    const ro = new ResizeObserver(look);
    ro.observe(nav);
    nav.querySelectorAll("[data-tab-key]").forEach((el) => ro.observe(el));
    return () => {
      nav.removeEventListener("scroll", look);
      ro.disconnect();
    };
  }, []);

  return (
    <>
      <div ref={topRef} aria-hidden="true" />
      {/* Full width of the page's column, so nothing shows beside the row as it scrolls under. */}
      <div ref={rowRef} data-detail-tabs="" className="sticky top-0 z-20 -mx-5 bg-background px-5 lg:-mx-8 lg:px-8">
        <div className="relative border-b border-border">
          <Tabs id={id} label={label} activeKey={view} className="gap-[15px] pr-[9px] sm:gap-6">
            {tabs.map((t) => {
              const href = viewHref(tabs, pathname, t.key);
              return (
                <Tab
                  key={t.key}
                  tabKey={t.key}
                  href={href}
                  label={t.label}
                  short={t.short}
                  flag={reports[t.key]?.flag ?? null}
                  scroll={false}
                  prefetch={false}
                  className="max-sm:pb-3.5 max-sm:pt-2.5 max-sm:[--tab-flag-top:11px]"
                  onClick={(e) => openInPlace(e, href, t.key === view)}
                />
              );
            })}
          </Tabs>
          <Edge side="left" on={more.left} />
          <Edge side="right" on={more.right} />
        </div>
      </div>
    </>
  );
}

/**
 * Overview's status strip: one cell per report, each the way into its tab. The
 * dot and the words come from the same Report as the tab's dot.
 */
export function ReportStrip<K extends string>({
  tabs,
  cells,
}: {
  tabs: readonly DetailTab<K>[];
  cells: { view: K; name: string; report: Report }[];
}) {
  const pathname = usePathname() ?? "";
  return (
    <StatusStrip label="Reports">
      {cells.map(({ view, name, report }) => {
        const href = viewHref(tabs, pathname, view);
        return (
          <StatusCell
            key={view}
            name={name}
            headline={report?.headline ?? null}
            note={report?.note ?? null}
            tone={report?.flag?.tone ?? null}
            href={href}
            scroll={false}
            prefetch={false}
            onClick={(e) => openInPlace(e, href, false)}
          />
        );
      })}
    </StatusStrip>
  );
}

function Edge({ side, on }: { side: "left" | "right"; on: boolean }) {
  return (
    <span
      aria-hidden="true"
      data-tab-edge={on ? side : undefined}
      className={cn(
        "pointer-events-none absolute inset-y-0 w-9 from-background to-transparent transition-opacity duration-150",
        side === "left" ? "left-0 bg-linear-to-r" : "right-0 bg-linear-to-l",
        !on && "opacity-0"
      )}
    />
  );
}
