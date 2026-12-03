"use client";

import * as React from "react";

/**
 * What a list looked like the last time it was on screen in this browser: its column widths, its filter counts'
 * widths. Kept in localStorage, so a new tab or a restarted browser already knows the shape and a page's first
 * visit in a tab does not move either (sessionStorage, used before, knew it only from the second visit in a tab).
 * A page's loading state takes that shape, so moving between pages does not make the content jump sideways when
 * the data arrives. Only the shape is used, never a stale value as if it were current: a
 * count's digits are kept invisible under the placeholder until the real number is in.
 *
 * Nothing is known on the server or on the very first visit in this browser (null): the plain placeholders stand in.
 */
const never = () => () => {};

/** The stored text for a key, or null. Falls back to what a tab kept in sessionStorage before this moved. */
export function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key) ?? sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

export function useRememberedText(key: string): string | null {
  return React.useSyncExternalStore(
    never,
    () => readStored(key),
    () => null
  );
}

export function rememberText(key: string, value: string): void {
  try {
    if (localStorage.getItem(key) !== value) localStorage.setItem(key, value);
  } catch {
    // private mode, or storage switched off: the plain placeholders stand in
  }
}

/**
 * Which of the app's width steps (Tailwind's md, lg, xl, 2xl) the window is in. Which columns a table hides
 * changes at these steps, so widths are only reused at the step they were measured at.
 */
export function widthStep(width: number): number {
  return [768, 1024, 1280, 1536].filter((w) => width >= w).length;
}

/**
 * Column shares of a table's width, in percent, one per heading that was showing, as stored with the width step
 * they were measured at. A hidden column takes no slot in the table's grid, so the shares are of the visible
 * columns only, and a <col> per share lines up with them only at the same step.
 */
export function readShares(raw: string | null, step: number | null): number[] | null {
  if (!raw || step === null) return null;
  try {
    const v = JSON.parse(raw);
    if (!v || v.step !== step || !Array.isArray(v.shares) || v.shares.length === 0) return null;
    if (!v.shares.every((n: unknown) => typeof n === "number" && n > 0 && n <= 100)) return null;
    return v.shares;
  } catch {
    return null;
  }
}
