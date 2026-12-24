/**
 * Sends backup schedule changes to GridPane at a rate it accepts.
 *
 * GridPane takes about two schedule changes a minute and answers 429 to the rest,
 * changing nothing. The page sends one change per request and waits here, in the
 * browser, so no request to the server has to stay open for minutes.
 *
 * Pure on purpose: the sending and the waiting are passed in, so a test can run
 * it with a pretend GridPane and no clock.
 */

/** Between two changes. A third change then lands 70 seconds after the first. */
export const CHANGE_GAP_SECONDS = 35;
/** After a 429 that does not say how long to wait. 56 seconds was once too short. */
export const REFUSED_WAIT_SECONDS = 70;
/** Tries for one change, the first included. Each refusal can extend GridPane's wait. */
export const MAX_TRIES = 3;

export type ChangeOutcome = {
  ok: boolean;
  /** GridPane's HTTP status, when it refused. */
  status?: number;
  /** "cache": GridPane took the change, Fleet's own copy did not. */
  stage?: string;
  /** How long GridPane asked us to wait, in seconds. */
  retryAfter?: number | null;
  /** The request itself was turned away (signed out, say): the rest would be too. */
  stop?: boolean;
  error?: string;
};

export type PacedResult<T> = { change: T; outcome: ChangeOutcome };

/** A wait GridPane sent in a header, in whole seconds. Null when absent or not a sensible number. */
export function retryAfterSeconds(...values: Array<string | null | undefined>): number | null {
  for (const value of values) {
    if (!value || !/^\d+$/.test(value.trim())) continue;
    const seconds = parseInt(value, 10);
    if (seconds > 0 && seconds <= 300) return seconds;
  }
  return null;
}

/** Only the entries that move. The site that keeps its slot needs no request. */
export function onlyMoves<P extends { id: number; hour: string | null; minute: string; day: string | null }>(
  plan: P[],
  current: Array<{ id: number; hour?: string | null; minute?: string | null; day?: string | null }>
): P[] {
  const same = (a: string | null | undefined, b: string | null | undefined) =>
    (a ?? null) === (b ?? null) || (a != null && b != null && parseInt(a, 10) === parseInt(b, 10));
  return plan.filter((p) => {
    const now = current.find((s) => s.id === p.id);
    return !now || !same(p.hour, now.hour) || !same(p.minute, now.minute) || !same(p.day, now.day);
  });
}

export async function sendPaced<T>(
  changes: T[],
  io: {
    send: (change: T) => Promise<ChangeOutcome>;
    wait: (seconds: number) => Promise<void>;
    onWait?: (seconds: number, why: "gap" | "refused", change: T) => void;
    onResult?: (result: PacedResult<T>, done: number) => void;
  }
): Promise<PacedResult<T>[]> {
  const results: PacedResult<T>[] = [];

  for (let i = 0; i < changes.length; i++) {
    const change = changes[i];
    if (i > 0) {
      io.onWait?.(CHANGE_GAP_SECONDS, "gap", change);
      await io.wait(CHANGE_GAP_SECONDS);
    }

    let outcome = await io.send(change);
    for (let tries = 1; !outcome.ok && !outcome.stop && outcome.status === 429 && tries < MAX_TRIES; tries++) {
      // One second over what GridPane asked for, so a retry never lands on the boundary.
      const seconds = outcome.retryAfter ? outcome.retryAfter + 1 : REFUSED_WAIT_SECONDS;
      io.onWait?.(seconds, "refused", change);
      await io.wait(seconds);
      outcome = await io.send(change);
    }

    const result = { change, outcome };
    results.push(result);
    io.onResult?.(result, results.length);
    if (outcome.stop) break;
  }

  return results;
}
