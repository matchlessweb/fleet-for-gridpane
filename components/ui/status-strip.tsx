import * as React from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { Led } from "./badge";

/**
 * StatusStrip — one cell per report, at the top of a page whose reports sit
 * behind tabs. A list of rows on phones; side by side once each cell has room for its one line:
 * three from `lg`, four from `xl` (two by two from `md`).
 */
export function StatusStrip({ label, className, children }: { label: string; className?: string; children: React.ReactNode }) {
  return (
    <nav
      aria-label={label}
      data-status-strip=""
      className={cn(
        // The gaps are the rules: the ground shows between the cells.
        "grid gap-px overflow-hidden rounded-md border border-line-strong bg-border",
        React.Children.count(children) > 3 ? "md:grid-cols-2 xl:grid-cols-4" : "lg:grid-cols-3",
        className
      )}
    >
      {children}
    </nav>
  );
}

/** One report: its name, what it says in a few words, and one line more. `null` while it loads: the same height. */
export function StatusCell({
  name,
  headline,
  note,
  tone = null,
  ...link
}: {
  name: string;
  headline: string | null;
  note: string | null;
  /** The dot beside the name, when the report needs a look. */
  tone?: "warn" | "danger" | null;
} & Omit<React.ComponentProps<typeof Link>, "children" | "className">) {
  return (
    <Link
      {...link}
      data-status-cell={name}
      data-tone={tone ?? "ok"}
      className="group relative flex min-w-0 flex-col gap-0.5 bg-panel-2 py-3 pl-4 pr-9 transition-colors duration-150 hover:bg-panel focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary"
    >
      <span className="flex min-h-[16px] items-center gap-1.5">
        <span className="eyebrow text-muted-foreground">{name}</span>
        {tone && (
          <>
            <Led tone={tone} />
            <span className="sr-only">needs a look</span>
          </>
        )}
      </span>
      <span className="flex min-h-[20px] items-center text-[13.5px] font-bold leading-[20px]">
        {headline ?? <span aria-hidden="true" className="block h-[10px] w-32 animate-pulse rounded-sm bg-border" />}
      </span>
      <span className="flex min-h-[18px] items-center text-[12px] leading-[18px] text-muted-foreground">
        {note ?? <span aria-hidden="true" className="block h-[8px] w-24 animate-pulse rounded-sm bg-border" />}
      </span>
      <ChevronRight
        size={14}
        strokeWidth={1.75}
        aria-hidden="true"
        className="absolute right-3.5 top-1/2 -translate-y-1/2 text-faint transition-colors duration-150 group-hover:text-foreground"
      />
    </Link>
  );
}
