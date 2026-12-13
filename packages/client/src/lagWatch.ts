/** docs/SPEC-connection-warning.md §1: a ping unanswered this long, or a round trip this long, is an unstable connection. */
export const LAG_SLOW_MS = 1000;
/** …and it stays shown until the connection has been fine this long (no flicker). */
export const LAG_CLEAR_MS = 3000;

/**
 * docs/SPEC-connection-warning.md §1: whether the connection is unstable, from the pings in flight and the last round
 * trip. Pure (times passed in), so the rule is tested without a socket.
 */
export class LagWatch {
  private slow = false;
  private fineSince: number | null = null;

  /**
   * `oldestPending`: when the oldest unanswered ping was sent (null: none); `lastRtt`: the last round trip (undefined: none
   * yet); `now`: the same clock as `oldestPending`. Returns whether to show the warning.
   */
  check(oldestPending: number | null, lastRtt: number | undefined, now: number): boolean {
    const bad = (oldestPending !== null && now - oldestPending > LAG_SLOW_MS) || (lastRtt !== undefined && lastRtt > LAG_SLOW_MS);
    if (bad) {
      this.slow = true;
      this.fineSince = null;
    } else if (this.slow) {
      this.fineSince ??= now;
      if (now - this.fineSince >= LAG_CLEAR_MS) {
        this.slow = false;
        this.fineSince = null;
      }
    }
    return this.slow;
  }

  /** The socket closed: not "unstable" (the reconnect notice takes over). */
  reset(): void {
    this.slow = false;
    this.fineSince = null;
  }
}
