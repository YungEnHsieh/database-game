import { cn } from 'cn';
import { useEffect, useRef, useState } from 'preact/hooks';
import { useLocation } from 'wouter-preact';
import type { TutorialRun } from '../auth.js';
import { END_DELAY_MS } from '../client.js';
import { CueLayer, Headline, TAG_RIM, chamfer, cueGeometry, rich, type Cue } from '../components/Cues.js';
import { Hud } from '../components/Hud.js';
import { DemoDirector } from '../demo/director.js';
import { useT } from '../i18n/index.js';
import type { GameScene } from '../scene/GameScene.js';
import { useFrame, useServices } from '../services.js';
import { veil } from '../ui/CloudVeil.js';
import { usePhone } from '../phone/mode.js';
import { PhoneMatch } from '../phone/PhoneMatch.js';

/** docs/SPEC-tutorial-split.md §1.1: every step, in the records' numbering (the page Settings opens plays all five). */
const ALL_STEPS: readonly number[] = [1, 2, 3, 4, 5];
/** A passed step's caption stays this long before the next one (§2). */
const PASS_HOLD_MS = 800;
/** Step 4: how long "try again" shows after an unblocked bolt. */
const RETRY_MS = 1200;
/**
 * docs/SPEC-tutorial-split.md §1.10: a whole island name typed — "press Space / Enter to send" under that plate. Step 1
 * (the very first send) at once; elsewhere only after this long without a key, so a quick player who sends at once
 * never sees it.
 */
const SEND_HINT_MS = 600;
/** docs/SPEC-tutorial-split.md §1.1: the second part's title stays this long (the opponent back up behind it). */
const INTERLUDE_MS = 1800;
/** docs/SPEC-tutorial-phone-fit.md §3: on a phone the free fights' line under the caption shows this long, then folds away. */
const SUB_PHONE_MS = 6000;
/** docs/SPEC-tutorial-phone-fit.md §2: on a phone at most this many labels carry text at once. */
const PHONE_LABELS = 2;
/** §2: which labels a phone keeps first — the send / move warnings, then the plate to type, the resonance bar, the hp bar */
const labelRank = (c: Cue) => (c.tone === 'warn' ? 0 : c.frame ? 1 : c.id === 'rage' ? 2 : 3);

/**
 * docs/SPEC-newcomer-path.md §1.1: a step not passed this long after it can be played (its island name is in the caption;
 * step 4: once the clock stops) shows the stuck hint — in effect each step's second line. Step 3 (the switch) never does.
 */
const STUCK_HINT_MS = 5_000;
/** docs/SPEC-newcomer-path.md §1.2: the bounds /api/tutorial takes for `steps`. */
const STEP_MS_MAX = 3_600_000;
const STEP_COUNT_MAX = 9999;
const clampInt = (n: number, max: number) => Math.max(0, Math.min(max, Math.round(n)));

/**
 * docs/SPEC-tutorial-headline.md §20: the step bar's paper — a double thin rim (outer and inner line in the tags'
 * warm brown), cut corners and a faint parchment grain, with a soft shadow (a drop-shadow on this layer only: a filter on
 * the bar would make it the box of the `fixed` cues inside it).
 */
const BAR_GRAIN =
  'radial-gradient(120% 140% at 15% 20%, rgb(255 255 255 / 0.35), transparent 55%), radial-gradient(90% 120% at 85% 90%, rgb(150 110 60 / 0.08), transparent 60%), repeating-linear-gradient(0deg, rgb(120 90 50 / 0.025) 0 2px, transparent 2px 4px), #F6EEDA';
function BarPaper() {
  return (
    <div aria-hidden="true" class="pointer-events-none absolute inset-0 drop-shadow-[0_4px_10px_rgba(62,45,28,0.25)]">
      <div class="absolute inset-0" style={{ background: TAG_RIM, clipPath: chamfer(8) }} />
      <div class="absolute inset-[1.5px]" style={{ background: '#F6EEDA', clipPath: chamfer(7.4) }} />
      <div class="absolute inset-[4px]" style={{ background: TAG_RIM, opacity: 0.75, clipPath: chamfer(6.3) }} />
      <div class="absolute inset-[5px]" style={{ background: BAR_GRAIN, clipPath: chamfer(5.9) }} />
    </div>
  );
}

/**
 * `/tutorial` (spec v2.34, round two v2.34.5): learn by doing on a fake match (`DemoDirector` tutorial mode) — attack,
 * teleport, the next-name tag, shield, ultimate — against a wand wizard who only shoots in the shield step. A spotlight
 * shows the step's island, islands appear 2 → 3 → 6, each step takes only its own island (the director's lock), the
 * clock stops before the shield step's bolt lands, and the kill ends on the match results screen. Every text comes from
 * `t.tutorial`. docs/SPEC-first-match-path.md: it opens on step 1 (no intro cards; steps 1, 4 and 5 carry a small note
 * with an arrow), reduced motion plays it too, Esc clears the typed word as in a match. The outcome is posted to
 * /api/tutorial; closing the tab mid-way posts `closed`.
 * docs/SPEC-newcomer-path.md: a step not passed in STUCK_HINT_MS adds the stuck hint and makes the caption's name blink.
 * Every post carries each entered step's time, submits, misses and hint (§1.2). docs/SPEC-first-match-teaches.md §1.2: nothing
 * sends a player here any more (START always matchmakes) — it is the optional page Settings opens: Skip at once, back to
 * /settings, and the fake match's results (no reward, no coins) when finished.
 * docs/SPEC-mobile-playable.md §1.6: in phone mode the same steps run on the phone's match screen (its stage and on-screen
 * keyboard; the step bar sits under its top bar) and the captions name the on-screen keys instead of Space / Enter / caps.
 */
export function TutorialPage() {
  const { client, account, prefs } = useServices();
  const [, navigate] = useLocation();
  const t = useT();
  const phone = usePhone();
  /** §1.6: the step lines that name a key, as the desktop or the phone has it. */
  const tp = t.tutorial.phone;
  const cap = phone
    ? { attack: tp.attackCap(t.phone.send), teleport: tp.teleportCap(t.phone.send), ult: tp.ultCap(t.phone.ult), stuck: tp.stuckHint(t.phone.send) }
    : { attack: t.tutorial.attackCap, teleport: t.tutorial.teleportCap, ult: t.tutorial.ultCap, stuck: t.tutorial.stuckHint };
  /** docs/SPEC-tutorial-split.md §1.1–1.3: the steps played, in the records' numbering — all five in one go (from Settings). */
  const steps: readonly number[] = ALL_STEPS;
  /** §1.1: between the parts — the opponent is back up and the second part's title is on screen */
  const [interlude, setInterlude] = useState(false);
  /** §1.10: this step's name was sent right — its cues are done (until the next step) */
  const [sent, setSent] = useState(false);
  /** 1–5. */
  const [step, setStep] = useState(1);
  const [passed, setPassed] = useState(false);
  /** docs/SPEC-newcomer-path.md §1.1: STUCK_HINT_MS on this step without passing it. */
  const [stuck, setStuck] = useState(false);
  /** The caption's island name, fixed when the step starts (step 4: when the clock stops). */
  const [name, setName] = useState('');
  const [stopped, setStopped] = useState(false);
  const [retry, setRetry] = useState(false);
  const director = useRef<DemoDirector | null>(null);
  const t0 = useRef(Date.now());
  const left = useRef(false);
  const torn = useRef(false);
  // the clouds of the way here (if any): drift them apart (no-op otherwise)
  useEffect(() => veil.reveal(), []);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const later = (ms: number, fn: () => void) => void timers.current.push(setTimeout(fn, ms));
  /** §1.2, per step entered (index = step − 1): when it started, when it was passed, whether the stuck hint showed. */
  const stepAt = useRef<number[]>([]);
  const passAt = useRef<number[]>([]);
  const hinted = useRef<boolean[]>([]);
  const stuckTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopStuck = () => {
    if (stuckTimer.current) clearTimeout(stuckTimer.current);
    stuckTimer.current = null;
    setStuck(false);
  };
  /** §1.1: step `n` can be played from now (its name is in the caption) — the hint comes STUCK_HINT_MS later unless passed. */
  const armStuck = (n: number) => {
    stopStuck();
    stuckTimer.current = setTimeout(() => {
      const d = director.current;
      if (!d || d.tutorialStep !== n || d.tutorialPassed) return;
      hinted.current[n - 1] = true;
      setStuck(true);
    }, STUCK_HINT_MS);
  };

  /** §1.2: one entry per step entered, up to the current one (its time runs to its pass, or to now). */
  const stepsLog = (): TutorialRun['steps'] => {
    const now = Date.now();
    const counts = director.current?.tutorialCounts ?? [];
    // docs/SPEC-tutorial-trim.md §1.1: step 3 is never entered — its entry is all zeros (Array.from fills the hole)
    const log = Array.from(stepAt.current, (at, i) =>
      at === undefined
        ? { ms: 0, submits: 0, misses: 0, hint: false }
        : {
            ms: clampInt((passAt.current[i] ?? stepAt.current[i + 1] ?? now) - at, STEP_MS_MAX),
            submits: clampInt(counts[i]?.submits ?? 0, STEP_COUNT_MAX),
            misses: clampInt(counts[i]?.misses ?? 0, STEP_COUNT_MAX),
            hint: !!hinted.current[i],
          },
    );
    return log.length ? log : undefined;
  };
  const record = (mode: TutorialRun['mode'], passedStep: number, skipped: boolean): Promise<void> | undefined => {
    left.current = true;
    // docs/SPEC-first-match-teaches.md §1.2: no `forced` any more (only the forced tutorial sent it; nothing pays now)
    return account?.recordTutorial({ mode, step: passedStep, skipped, nextName: prefs.nextName.get(), ms: Math.min(STEP_MS_MAX, Date.now() - t0.current), steps: stepsLog() });
  };
  /** Stop the fake match and hand the client back (every way out; the results keep `state` for their screen). */
  const teardown = (reset: boolean) => {
    if (torn.current) return;
    torn.current = true;
    for (const x of timers.current) clearTimeout(x);
    if (stuckTimer.current) clearTimeout(stuckTimer.current);
    client.setDemo(null);
    director.current?.stop();
    if (reset) client.state.reset();
    client.tutorial = false;
    client.net.resetClock(); // never back to the lobby with the clock stopped
    client.scene.setSpotlight(null);
    client.scene.setShownIslands(null);
    client.scene.setTypeTarget(null);
    client.scene.setCaret(false);
    client.scene.setShotsFaint(false);
  };
  /** Skip: back to Settings (§1.1). */
  const leave = (mode: TutorialRun['mode'], passedStep: number, skipped: boolean) => {
    if (left.current) return;
    record(mode, passedStep, skipped);
    navigate('/settings', { replace: true });
  };
  const exit = () => {
    const d = director.current;
    const s = d?.tutorialStep ?? 1;
    const finished = s === 5 && !!d?.tutorialPassed;
    leave('scene', finished ? 5 : passedBefore(s), !finished);
  };
  /** The ultimate knocked the opponent out (after the fall plays out): the match results (VICTORY), no reward. */
  const finish = () => {
    if (left.current) return;
    record('scene', 5, false);
    teardown(false);
    director.current?.tutorialEnd();
    client.endTutorial(true);
    navigate('/results', { replace: true });
  };
  /** Go to step `n` with its caption already in place (its name fixed now; step 4's comes when the clock stops). */
  const goStep = (n: number) => {
    const d = director.current;
    if (!d) return;
    d.setTutorialStep(n);
    setStep(n);
    setPassed(false);
    setStopped(false);
    setSent(false);
    // docs/SPEC-newcomer-path.md §1.1–1.2: the step's clock starts; its stuck hint starts over — now where the name is
    // already in the caption (step 1), at the clock stop in steps 2, 4 and 5 (docs/SPEC-tutorial-split.md); never in the
    // free fight of step 3 (nothing to type in particular).
    stepAt.current[n - 1] = Date.now();
    stopStuck();
    const nameLater = n === 2 || n === 4 || n === 5;
    if (!nameLater && n !== 3) armStuck(n);
    setName(nameLater ? '' : (d.tutorialIsland()?.name ?? ''));
  };
  /** The last step passed before step `s` (0 = none), in the records' numbering (the second part starts after step 3). */
  const passedBefore = (s: number) => {
    const i = steps.indexOf(s);
    return i > 0 ? steps[i - 1]! : Math.max(0, s - 1);
  };
  /** docs/SPEC-first-match-path.md §1.5: the tab is closing mid-way — one `closed` row (with its steps so far, docs/SPEC-newcomer-path.md §1.2). */
  const onPageHide = useRef(() => {});
  onPageHide.current = () => {
    if (left.current) return;
    left.current = true;
    const d = director.current;
    const passedStep = d ? (d.tutorialPassed ? d.tutorialStep : passedBefore(d.tutorialStep)) : 0;
    account?.recordTutorialOnClose({ mode: 'scene', step: Math.max(0, passedStep), skipped: false, closed: true, nextName: prefs.nextName.get(), ms: Math.min(STEP_MS_MAX, Date.now() - t0.current), steps: stepsLog() });
  };

  useEffect(() => {
    client.state.reset();
    client.tutorial = true;
    const d = new DemoDirector(client.state, () => client.net.serverNow(), { tutorial: true, clock: client.net });
    director.current = d;
    d.onTutorial = (e) => {
      if (e === 'retry') {
        setRetry(true);
        later(RETRY_MS, () => setRetry(false));
        return;
      }
      if (e === 'sent') {
        setSent(true);
        return;
      }
      if (e === 'freeze') {
        setName(d.tutorialIsland()?.name ?? '');
        setStopped(true);
        armStuck(d.tutorialStep);
        return;
      }
      const n = d.tutorialStep;
      passAt.current[n - 1] = Date.now();
      stopStuck();
      setPassed(true);
      // docs/SPEC-tutorial-split.md: the next step; past step 5 the run is done (the opponent's fall plays out first).
      // §1.1: after step 3 the opponent gets back up once and the second part's title shows, then the shield step.
      if (n === 5) return later(END_DELAY_MS, finish);
      if (n === 3)
        return later(END_DELAY_MS, () => {
          d.respawnFoe();
          setInterlude(true);
          later(INTERLUDE_MS, () => {
            setInterlude(false);
            goStep(4);
          });
        });
      later(PASS_HOLD_MS, () => goStep(n + 1));
    };
    d.start();
    goStep(steps[0]!);
    client.setDemo((word) => d.submit(word));
    void account?.ensureSession(); // §1.5: a session for the `closed` row (a first START comes here before any)
    const hide = () => onPageHide.current();
    window.addEventListener('pagehide', hide);
    return () => {
      window.removeEventListener('pagehide', hide);
      teardown(true);
    };
  }, []);

  // Each step: which islands are shown (2 → 3 → 6). docs/SPEC-tutorial-split.md §1.5: the spotlight only while one
  // particular name is asked for — step 1, and steps 2, 4 and 5 once the clock has stopped; never in a free fight (the
  // scene adds the island you stand on, v2.34.6).
  useEffect(() => {
    const d = director.current;
    const me = client.state.self;
    const foe = client.state.room?.players.find((p) => p.id !== me?.id);
    if (!d || !me || !foe) return;
    const isl = d.tutorialIsland();
    const pair = [me.islandId, foe.islandId];
    client.scene.setShownIslands(step <= 1 ? pair : step === 2 && isl ? [...pair, isl.id] : null);
    const asking = step === 1 || ((step === 2 || step === 4 || step === 5) && stopped);
    client.scene.setSpotlight(asking && isl ? [isl.id] : null);
  }, [step, stopped]);
  const shown = step === 5 ? name.toUpperCase() : name;
  // docs/SPEC-tutorial-split.md §1.16: while the clock is stopped waiting for a name, the bolt in the air is see-through
  // (it may hang right over the name plate to type)
  useEffect(() => client.scene.setShotsFaint(stopped && !passed && !sent), [stopped, passed, sent]);
  // docs/SPEC-newcomer-path.md §1.10: my bubble marks the letters that do not fit the word this step asks for.
  // docs/SPEC-tutorial-split.md §1.7: while one particular name is asked for, its next letter blinks on its plate (the
  // scene, from the type target) and my bubble shows a blinking caret — even before I type
  useEffect(() => {
    const asked = !!shown && !passed && !sent;
    client.scene.setTypeTarget(asked ? shown : null);
    client.scene.setCaret(asked);
  }, [shown, passed, sent]);
  // docs/SPEC-tutorial-headline.md §2: the caption's point as a title in the middle — what is happening and what to do
  // now — kept for the whole stage (not over the second part's title; gone once the step is passed)
  const th = t.tutorial.headline;
  const title: { text: string; tone: 'enemy' | 'self' | 'shield' | 'rage' } | null =
    interlude || passed
      ? null
      : step === 1
        ? { text: th.attack, tone: 'enemy' }
        : step === 2
          ? stopped ? { text: th.dodge, tone: 'self' } : { text: th.incoming, tone: 'enemy' }
          : step === 3
            ? { text: th.knockOut, tone: 'enemy' }
            : step === 4
              ? stopped ? { text: th.shield, tone: 'shield' } : { text: th.incoming, tone: 'enemy' }
              : stopped ? { text: th.ult, tone: 'rage' } : { text: th.rage, tone: 'rage' };
  /** §1.1: stuck — the name to type blinks (opacity only, so reduced motion keeps it too). */
  const blink = stuck && !passed && 'animate-[splashBlink_1s_ease-in-out_infinite]';
  const caption = interlude ? (
      t.tutorial.part2Title
    ) : passed ? (
      <>
        {'✓ '}
        <b data-name class="text-self">{shown}</b>
      </>
    ) : step === 1 ? (
      <>
        {rich(cap.attack)}
        <b data-name class={cn('text-xl text-enemy', blink)}>{shown}</b>
      </>
    ) : step === 2 ? (
      // docs/SPEC-tutorial-split.md §1.1: the bolt comes first; the clock stops and the empty island's name joins the caption
      <>
        {rich(t.tutorial.shieldWait)}
        {stopped ? (
          <>
            {' '}
            {rich(cap.teleport)}
            <b data-name class={cn('text-xl text-self', blink)}>{shown}</b>
          </>
        ) : null}
      </>
    ) : step === 3 ? (
      // docs/SPEC-tutorial-split.md §1.1: the free fight — no name to type in particular
      rich(t.tutorial.freeCap)
    ) : step === 4 ? (
      // One caption for the whole step: the second sentence and the name join it when the clock stops (no jump).
      <>
        {rich(t.tutorial.shieldWait)}
        {stopped ? (
          <>
            {' '}
            {rich(t.tutorial.shieldCap)}
            <b data-name class={cn('text-xl text-shield', blink)}>{shown}</b>
          </>
        ) : null}
      </>
    ) : stopped ? (
      <>
        {rich(cap.ult)}
        <b data-name class={cn('text-xl text-rage', blink)}>{shown}</b>
      </>
    ) : (
      // docs/SPEC-tutorial-split.md §1.2: the second free fight, until resonance fills (then the clock stops)
      rich(t.tutorial.rageCap)
    );

  // docs/SPEC-tutorial-split.md §1.5: the cues where the player looks — what to type is framed on its plate, what is
  // happening is a short label over the wizard it concerns. Recomputed every frame (names change, wizards move).
  const tc = t.tutorial.cue;
  /** §1.10: my buffer as last seen, and when it changed */
  const lastBuf = useRef('');
  const bufAt = useRef(0);
  /** §1.9: CapsLock is on (from my last key) — the capitals hint says so */
  const capsOn = useFrame(() => client.scene.capsLockOn);
  // §13: under 共鳴滿了，放大招！ — how to type the capitals (the phone: its ultimate key first)
  const titleSub = step === 5 && stopped && !passed && !interlude ? rich(phone ? t.tutorial.ultSubPhone(t.phone.ult) : capsOn ? t.tutorial.ultSubCapsOn : t.tutorial.ultSub) : undefined;
  const cues = useFrame((): Cue[] => {
    // §1.10: when my buffer last changed (for the send cue's pause)
    const buf = client.typed;
    if (buf !== lastBuf.current) {
      lastBuf.current = buf;
      bufAt.current = performance.now();
    }
    const d = director.current;
    const room = client.state.room;
    const me = client.state.self;
    const foe = room?.players.find((p) => p.id !== me?.id);
    if (!d || !room || !me || !foe || passed || sent) return [];
    const { at, box, under, keepClear, fit } = cueGeometry(client, phone);
    const over = (k: 'selfRage' | 'selfHp', dy = 0) => {
      const a = client.scene.anchor(k);
      if (!a) return undefined;
      const p = at(a);
      return { x: p.x, y: p.y + dy };
    };
    // an enemy bolt on its way to my island (the free fights: time to teleport)
    const incoming = room.shots.some((x) => x.pid !== me.id && x.to === me.islandId);
    const foePlate = box(foe.islandId);
    const myPlate = box(me.islandId);
    const out: Cue[] = [];
    if (interlude) return out;
    if (step === 1) out.push({ id: 'attack', tone: 'enemy', isl: foe.islandId, frame: foePlate, at: under(foePlate), text: tc.attack });
    if ((step === 2 || step === 4) && !stopped) out.push({ id: 'incoming', tone: 'warn', isl: me.islandId, at: under(myPlate), text: tc.incoming });
    if (step === 2 && stopped) {
      const isl = d.tutorialIsland();
      const b = isl ? box(isl.id) : undefined;
      out.push({ id: 'dodge', tone: 'self', isl: isl?.id, frame: b, at: under(b), text: tc.dodge });
    }
    if (step === 4 && stopped) out.push({ id: 'shield', tone: 'shield', isl: me.islandId, frame: myPlate, at: under(myPlate), text: tc.shield });
    if (step === 3 || (step === 5 && !stopped)) {
      out.push({ id: 'foe', tone: 'enemy', isl: foe.islandId, frame: foePlate, at: under(foePlate), text: step === 3 ? tc.knockOut : tc.hitForRage });
      if (incoming) out.push({ id: 'move', tone: 'warn', isl: me.islandId, at: under(myPlate), text: tc.move });
    }
    if (step === 5 && !stopped) {
      // left of my resonance bar (its anchor is the bar's middle; the bar is about 100 px wide on the desktop stage)
      const r = over('selfRage', 0);
      out.push({ id: 'rage', tone: 'rage', side: true, at: r ? { x: r.x - (phone ? 40 : 56), y: r.y } : undefined, alt: r ? { x: r.x + (phone ? 40 : 56), y: r.y } : undefined, text: tc.rage });
      // docs/SPEC-tutorial-headline.md §8: and right over it, lined up with it (same right edge), the hp bar's label — the
      // bars are only a few px apart, so its arrow runs from the label down to the left end of the hp bar
      const h = over('selfHp', 0);
      if (r && h) {
        const lx = r.x - (phone ? 40 : 56) - 10; // the resonance label's right edge (its tip is 10 px wide)
        const ly = r.y - (phone ? 22 : 26); // one label height above it
        // the same x as the resonance label's tip, aimed a little above the hp anchor so it lands on the bar (eyeballed)
        const tip = { x: r.x - (phone ? 40 : 56), y: h.y - (phone ? 3 : 4) };
        // §28: its mirror on the bars' right side (keepClear flips the lead's dx)
        const alt = { x: r.x + (phone ? 40 : 56), y: tip.y };
        out.push({ id: 'hp', tone: 'self', side: true, lead: { dx: tip.x - lx, dy: tip.y - ly }, at: tip, alt, text: tc.hp });
      }
    }
    if (step === 5 && stopped) {
      out.push({ id: 'ult', tone: 'rage', isl: foe.islandId, frame: foePlate, at: under(foePlate), text: tc.ult });
      // docs/SPEC-tutorial-headline.md §27: the resonance label stays through the stop, saying the bar is full
      const r = over('selfRage', 0);
      out.push({ id: 'rage', tone: 'rage', side: true, at: r ? { x: r.x - (phone ? 40 : 56), y: r.y } : undefined, alt: r ? { x: r.x + (phone ? 40 : 56), y: r.y } : undefined, text: tc.rageFull });
    }
    // §1.10: a whole island name typed (all lower case, or all capitals) — the label under that plate says to send it;
    // where one particular name is asked for, only that name, as asked (step 5: in capitals)
    const word = buf.toLowerCase();
    const cased = buf.length > 0 && (buf === word || buf === buf.toUpperCase());
    const asked = shown && !passed ? shown : null;
    const whole = cased && (asked === null || buf === asked) ? room.islands.find((i) => i.name === word) : undefined;
    if (whole && performance.now() - bufAt.current >= (step === 1 ? 0 : SEND_HINT_MS)) {
      const text = phone ? tc.sendPhone(t.phone.send) : tc.send;
      const own = out.find((c) => c.isl === whole.id && c.text);
      if (own) {
        own.text = text;
        own.tone = 'warn';
        own.id = 'send';
      } else out.push({ id: 'send', tone: 'warn', isl: whole.id, at: under(box(whole.id)), text });
    }
    // docs/SPEC-tutorial-phone-fit.md §2: a phone keeps the PHONE_LABELS most needed labels' text (frames stay)
    if (phone) {
      const keep = new Set(out.filter((c) => c.at && c.text).sort((a, b) => labelRank(a) - labelRank(b)).slice(0, PHONE_LABELS));
      for (const c of out) if (c.text && !keep.has(c)) c.text = undefined;
    }
    return fit(keepClear(out)); // docs/SPEC-tutorial-headline.md §26; docs/SPEC-tutorial-phone-fit.md §1
  });
  /** Skip is shown at once (docs/SPEC-first-match-teaches.md §1.2: the page is only opened from Settings), until the last step is passed */
  const skipShown = !(step === 5 && passed);

  // §20: lines under the caption (the free fights' line, the stuck hint, the desktop's capitals line) — the divider shows over them
  const subOn = (step === 3 || (step === 5 && !stopped)) && !passed && !interlude;
  // docs/SPEC-tutorial-phone-fit.md §3: a phone folds that line away SUB_PHONE_MS after it shows
  const [subFolded, setSubFolded] = useState(false);
  useEffect(() => {
    setSubFolded(false);
    if (!phone || !subOn) return;
    const id = setTimeout(() => setSubFolded(true), SUB_PHONE_MS);
    return () => clearTimeout(id);
  }, [phone, subOn, step]);
  const subShown = subOn && !(phone && subFolded);
  const hasSub = subShown || (stuck && !passed) || (!phone && step === 5 && stopped && !passed);
  const bar = (
    <div
      id="tutorialBar"
      class="theme-paper absolute inset-x-0 bottom-1 z-20 mx-auto flex w-[min(1100px,calc(100%-32px))] flex-col gap-1 px-4 py-2 font-game text-fg phone:relative phone:z-auto phone:w-full phone:gap-1.5 phone:px-3 phone:py-2 phone:[@media(max-height:640px)]:gap-1 phone:[@media(max-height:640px)]:py-1.5"
    >
      <BarPaper />
      {/* docs/SPEC-tutorial-phone-fit.md §3: a phone has two rows — the progress and the buttons above, the caption the whole width under them */}
      <div class="relative flex items-center gap-4 phone:grid phone:grid-cols-[1fr_auto] phone:gap-x-2 phone:gap-y-1">
        {/* §20: the progress on a low-contrast plate of its own, apart from the text */}
        {/* §25: the caption truly centred — the progress (left) and the buttons (right) sit in two equal side columns */}
        <div class="flex min-w-max flex-1 basis-0 justify-start phone:col-start-1 phone:row-start-1">
        <span id="tutorialStep" data-step={step} class="flex-none bg-[rgb(181_161_132/0.2)] px-2.5 py-1 text-sm font-semibold text-muted phone:px-2 phone:py-0.5 phone:text-xs phone:[@media(max-height:640px)]:text-[11px]" style={{ clipPath: chamfer(4) }}>{t.tutorial.part(step <= 3 ? 1 : 2)} · {t.tutorial.step(step <= 3 ? step : step - 3, step <= 3 ? 3 : 2)}</span>
        </div>
        <span id="tutorialCaption" class="min-w-0 shrink text-center text-lg leading-snug font-bold [&_b]:font-bold phone:col-span-2 phone:row-start-2 phone:text-[15px] phone:[@media(max-height:640px)]:text-sm">
          {caption}
          {retry ? <b class="ml-3 animate-pulse text-enemy">{t.tutorial.retry}</b> : null}
        </span>
        <div class="flex min-w-max flex-1 basis-0 items-center justify-end gap-2 phone:col-start-2 phone:row-start-1">
        {/* the phone keeps Skip in the bar (the bar is the top of its screen); the desktop has it top left (below) */}
        {phone && skipShown ? (
          <button id="tutorialSkip" type="button" class="btn-paint btn-paint-room flex-none" onClick={exit}>
            {t.tutorial.skip}
          </button>
        ) : null}
        </div>
      </div>
      {/* §20: a rule with a diamond in the middle between the caption and the lines under it */}
      {hasSub ? (
        <div aria-hidden="true" class="relative flex items-center gap-2 px-8 phone:px-4">
          <i class="h-px flex-1" style={{ background: TAG_RIM, opacity: 0.7 }} />
          <i class="size-[7px] rotate-45 border bg-[#F8F0DF]" style={{ borderColor: TAG_RIM }} />
          <i class="h-px flex-1" style={{ background: TAG_RIM, opacity: 0.7 }} />
        </div>
      ) : null}
      {/* docs/SPEC-tutorial-split.md §1.11: the free fights spell out what to do under their short caption */}
      {subShown ? (
        <p id="tutorialSub" class="relative m-0 text-center text-[15px] leading-snug font-medium text-fg phone:text-xs phone:leading-tight">
          {rich(step === 3 ? t.tutorial.freeSub : t.tutorial.rageSub)}
        </p>
      ) : null}
      {stuck && !passed ? (
        <p id="tutorialStuck" class="relative m-0 text-center text-[15px] leading-snug font-medium text-fg phone:text-xs phone:leading-tight phone:[@media(max-height:640px)]:text-[11px]">
          {rich(cap.stuck)}
        </p>
      ) : null}
      {/* docs/SPEC-tutorial-trim.md §1.2: how to type capitals (desktop; the phone has the ultimate key) */}
      {step === 5 && stopped && !passed ? (
        <p id="tutorialCaps" class="relative m-0 text-center text-[15px] leading-snug font-medium text-fg phone:hidden">
          {/* docs/SPEC-tutorial-split.md §1.9: Shift or CapsLock — and once CapsLock is on, just type */}
          {rich(capsOn ? t.tutorial.capsOnHint : t.tutorial.capsHint)}
        </p>
      ) : null}
      <CueLayer cues={cues} />
      {/* §1.1: the second part's title, big in the middle of the sea for a moment */}
      {/* docs/SPEC-tutorial-headline.md §23: in the same style as the stages' titles (amber, as before) */}
      {interlude ? <Headline stay id="tutorialInterlude" n="part2" text={t.tutorial.part2Title} tone="warn" /> : null}
      {/* docs/SPEC-tutorial-headline.md §2: the stage's title, big in the middle for as long as the stage lasts */}
      {title ? <Headline stay n={title.text} text={title.text} tone={title.tone} sub={titleSub} /> : null}
    </div>
  );
  // §1.6: a phone plays it on the match screen (no leave button: the desktop's tutorial has none)
  // docs/SPEC-tutorial-split.md §1.13: no timer in the tutorial (it has no time limit; its clock even stops)
  if (phone) return <PhoneMatch leave={false} head={bar} clock={false} />;
  return (
    <>
      <div class="absolute inset-0">
        <Hud clock={false} />
      </div>
      {/* docs/SPEC-tutorial-split.md §1.15: Skip (a replay from Settings only) top left — where a match's leave button is */}
      {skipShown ? (
        <button id="tutorialSkip" type="button" class="btn-paint btn-paint-room absolute top-2 left-3 z-20" onClick={exit}>
          {t.tutorial.skip}
        </button>
      ) : null}
      {bar}
    </>
  );
}
