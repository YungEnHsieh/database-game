/**
 * docs/SPEC-pacing-blend-figures.md §1: the pacing behind ui/frameClock.ts, DOM-free so `npm test` can drive it with a
 * fake clock (test/framePacer.test.ts).
 *
 * A subscriber asks for a frame rate; it runs once per N screen refreshes, N = max(1, round(refresh rate ÷ rate)). So a
 * 60 fps subscriber on a 144 Hz screen draws every 2nd refresh (72 fps), never a mix of 2nd and 3rd, and subscribers
 * with the same N land on the same refreshes.
 *
 * Refreshes are counted from the rAF timestamps, not from the rAF callbacks: a page the browser cannot keep up with gets
 * a callback only every few refreshes, and those refreshes still count. A 60 fps subscriber on a 120 Hz screen that
 * delivers every 3rd refresh then runs on every callback (40 fps), not every other one (20). Likewise the screen's rate
 * is the floor of the rAF intervals that recur often enough (late frames only lengthen them), so load cannot make it look
 * slower, and a few early callbacks cannot make it look faster.
 */

/** The refresh rate assumed until one is measured. */
export const DEFAULT_HZ = 60;
/** rAF intervals looked at (the most recent ones). */
export const METER_WINDOW = 60;
/** Intervals needed before the first estimate of a measurement. */
export const METER_MIN = 20;
/**
 * The screen's interval is the shortest interval that makes up at least this share of the window (within CLUSTER_SPREAD of
 * each other): late frames only ever lengthen an interval, so the floor is the screen. A share, not a count: after a late
 * frame a browser may deliver the next one early, and a handful of such short gaps (three were enough at first: replayed
 * with the owner's 120 Hz screen's intervals it read about 180 Hz, and a 30 fps subscriber ran at 20) must not be taken
 * for the screen.
 * A page so loaded that fewer of its frames than this are on time reads slow; every callback draws then anyway.
 */
const CLUSTER_SHARE = 0.2;
const CLUSTER_SPREAD = 0.15;
/**
 * The estimate in use is wrong when fewer than this share of a full window's intervals are a whole number of its
 * refreshes (within REFINE_SPREAD): load gives whole multiples, a wrong estimate gives intervals in between. The epoch
 * starts over then (the next estimate is taken whether faster or slower).
 */
const FIT_SHARE = 0.5;
/**
 * Within one measurement the rate in use changes in two ways only. A window that reads at least FASTER_SCREEN faster has
 * found the screen behind a loaded page (load misleads by a whole refresh or more, ≥ 33 %): taken at once. Otherwise the
 * rate follows the mean of every interval of the measurement (per refresh; it settles as they add up, where the floor of
 * one window of wandering intervals reads a few % fast), and only when that mean is METER_SLACK away from the rate in
 * use — so a rate near a half (90 Hz at 60 fps) does not flip N back and forth.
 */
const FASTER_SCREEN = 0.15;
const METER_SLACK = 0.02;
/** Shorter gaps are not refreshes (two callbacks in one frame). */
const MIN_GAP_MS = 2;
/** Longer gaps are pauses (the tab was in the background), not the screen's interval; they still count as refreshes. */
const MAX_GAP_MS = 100;
/** The refinement trusts intervals up to this many refreshes long (a multiple further out may be rounded wrong)… */
const REFINE_MAX_MULTIPLE = 4;
/** …and only those this close to a whole number of refreshes. */
const REFINE_SPREAD = 0.25;

/**
 * The screen's refresh rate. Each measurement (an epoch: from the start, a `reset()`, or when the rate in use stops
 * fitting the intervals) starts from the floor of the last METER_WINDOW rAF intervals (the shortest one that recurs often
 * enough), refined by the whole refreshes the intervals span. After that it only jumps to a clearly faster screen (load
 * makes intervals longer, so a shorter steady interval is the better evidence) and otherwise settles on the mean of the
 * measurement's intervals. A new epoch may go either way.
 */
export class RefreshMeter {
  hz = DEFAULT_HZ;
  private last = -1;
  private readonly gaps = new Float64Array(METER_WINDOW);
  private size = 0;
  private next = 0;
  /** No estimate yet in this epoch: the first one is taken whatever it is. */
  private fresh = true;
  /** This measurement's intervals that are a whole number of refreshes of the rate in use: their span and those refreshes. */
  private span = 0;
  private refreshes = 0;
  private readonly sorted = new Float64Array(METER_WINDOW);

  /** The screen's interval in use (ms). */
  get interval(): number {
    return 1000 / this.hz;
  }

  /** One rAF timestamp (ms); returns the screen refreshes since the previous one (at least 1). */
  push(now: number): number {
    const gap = this.last < 0 ? -1 : now - this.last;
    this.last = now;
    if (gap < 0) return 1;
    if (gap >= MIN_GAP_MS && gap <= MAX_GAP_MS) this.measure(gap);
    // rounding each step keeps an error in the interval from adding up
    return Math.max(1, Math.round(gap / this.interval));
  }

  private measure(gap: number): void {
    this.gaps[this.next] = gap;
    this.next = (this.next + 1) % METER_WINDOW;
    if (this.size < METER_WINDOW) this.size++;
    if (this.size < METER_MIN) return;
    const s = this.sorted.subarray(0, this.size);
    s.set(this.gaps.subarray(0, this.size));
    s.sort();
    // the estimate in use no longer fits what is seen (not load: that gives whole multiples of it): measure afresh
    if (!this.fresh && this.size === METER_WINDOW) {
      let fit = 0;
      for (const g of s) {
        const k = g / this.interval;
        if (Math.round(k) >= 1 && Math.abs(k - Math.round(k)) <= REFINE_SPREAD) fit++;
      }
      if (fit < FIT_SHARE * this.size) this.fresh = true;
    }
    const cluster = Math.max(3, Math.ceil(CLUSTER_SHARE * this.size));
    let p = 0;
    for (let i = 0; i + cluster - 1 < this.size; i++) {
      if (s[i + cluster - 1]! > s[i]! * (1 + CLUSTER_SPREAD)) continue;
      p = s[i + ((cluster - 1) >> 1)]!;
      break;
    }
    if (!p) return;
    // The floor of jittered intervals sits a little short; the intervals' span over the whole refreshes they hold pins
    // the interval down (twice: the second pass rounds with the corrected interval).
    for (let pass = 0; pass < 2; pass++) {
      let span = 0;
      let refreshes = 0;
      for (const g of s) {
        const k = Math.round(g / p);
        if (k < 1 || k > REFINE_MAX_MULTIPLE || Math.abs(g / p - k) > REFINE_SPREAD) continue;
        span += g;
        refreshes += k;
      }
      if (refreshes) p = span / refreshes;
    }
    const hz = 1000 / p;
    if (this.fresh || hz > this.hz * (1 + FASTER_SCREEN)) {
      this.hz = hz;
      this.fresh = false;
      this.span = 0;
      this.refreshes = 0;
      return;
    }
    const k = Math.round(gap / this.interval);
    if (k < 1 || k > REFINE_MAX_MULTIPLE || Math.abs(gap / this.interval - k) > REFINE_SPREAD) return;
    this.span += gap;
    this.refreshes += k;
    const mean = (1000 * this.refreshes) / this.span;
    if (this.refreshes >= METER_WINDOW && Math.abs(mean / this.hz - 1) > METER_SLACK) this.hz = mean;
  }

  /** The loop stopped: the next timestamp starts a new chain of intervals (the estimate stays). */
  pause(): void {
    this.last = -1;
  }

  /**
   * A new epoch (the tab came back to the front, the window moved or was resized: maybe another screen): the window is
   * emptied, and the next estimate is taken whether faster or slower. The old rate holds until then.
   */
  reset(): void {
    this.last = -1;
    this.size = 0;
    this.next = 0;
    this.fresh = true;
  }
}

/** Refreshes per call for a subscriber that wants `fps` (Infinity: every refresh) on an `hz` screen; 0: never. */
export function divisor(hz: number, fps: number): number {
  if (!(fps > 0)) return 0;
  if (!Number.isFinite(fps)) return 1;
  return Math.max(1, Math.round(hz / fps));
}

/** Asked every refresh: the frames per second wanted (`Infinity` every refresh, 0 asleep); `focused` false in the background. */
export type Rate = (focused: boolean) => number;

interface Sub {
  fn: (now: number) => void;
  rate: Rate;
  first: boolean;
}

/** The subscribers and the refresh count; ui/frameClock.ts calls `tick` from its one requestAnimationFrame loop. */
export class FramePacer {
  readonly meter = new RefreshMeter();
  /** Screen refreshes so far, counted from the rAF timestamps (a late callback counts the refreshes it missed). */
  count = 0;
  private readonly subs = new Set<Sub>();

  get size(): number {
    return this.subs.size;
  }

  /** Returns the unsubscribe. */
  add(fn: (now: number) => void, rate: Rate): () => void {
    const s: Sub = { fn, rate, first: true };
    this.subs.add(s);
    return () => {
      this.subs.delete(s);
    };
  }

  /** N for a subscriber wanting `fps` on the screen as measured now. */
  divisor(fps: number): number {
    return divisor(this.meter.hz, fps);
  }

  /**
   * One rAF callback at time `now`. A subscriber with divisor N runs when this callback crossed into a new slot of N
   * refreshes (`floor(count / N)` changed): exactly every N-th refresh when the browser keeps up, every callback when
   * it delivers fewer than one per slot, and never twice in a slot.
   */
  tick(now: number, focused: boolean): void {
    const prev = this.count;
    this.count += this.meter.push(now);
    for (const s of this.subs) {
      const n = divisor(this.meter.hz, s.rate(focused));
      // a subscriber always gets its first frame (its elements are placed then), even while asleep
      if (s.first) s.first = false;
      else if (n === 0 || Math.floor(prev / n) === Math.floor(this.count / n)) continue;
      s.fn(now);
    }
  }
}
