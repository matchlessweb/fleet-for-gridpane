/**
 * overlay-bus — one overlay open at a time. Pure module, no React.
 * Every overlay claims on open (closing any previous one) and releases
 * on close/unmount.
 *
 * The browser's Back and Forward close whatever holds the claim: they can
 * change the page behind without removing it (a detail page's tabs), and an
 * overlay must not outlive what it was opened on. An overlay that refuses to
 * close keeps its claim.
 */

let current: (() => void) | null = null;
let currentOnHistory: (() => void) | null = null;

const onHistory = () => (currentOnHistory ?? current)?.();

function hold(close: (() => void) | null, closeOnHistory: (() => void) | null = null): void {
  current = close;
  currentOnHistory = closeOnHistory;
  if (typeof window === "undefined") return;
  // The same function: adding it twice listens once.
  if (close) window.addEventListener("popstate", onHistory);
  else window.removeEventListener("popstate", onHistory);
}

/** `closeOnHistory` stands in for `close` on Back and Forward, for an overlay that has to know the difference. */
export function claimOverlay(close: () => void, closeOnHistory?: () => void): void {
  if (current && current !== close) current();
  hold(close, closeOnHistory);
}

export function releaseOverlay(close: () => void): void {
  if (current === close) hold(null);
}

export function closeCurrentOverlay(): void {
  const close = current;
  hold(null);
  if (close) close();
}

/** Call once an overlay is gone: focus that went with it goes to `el`, unless something has already taken it. */
export function refocusIfLost(el: HTMLElement | null | undefined): void {
  const now = document.activeElement;
  if ((!now || now === document.body) && el?.isConnected) el.focus({ preventScroll: true });
}
