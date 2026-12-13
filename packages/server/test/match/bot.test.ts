/** Bots: simulated rtt, the human2 policy, pause floor and rename perception, the frost bot. Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIVE_PROFILE,
  FROST_STACKS_TO_FREEZE,
  FROST_STACK_FREEZE_MS,
  RAGE_MAX,
  TICK_MS,
  caseKey,
  liveGraceNames,
  type WeaponId,
  PAUSE_MS,
  type MatchRecord,
} from '@typewizard/shared';
import { WPM_LADDER } from '@typewizard/analytics';
import { BOT_PROFILES, PAUSE_MAX_MS, PAUSE_MIN_MS, PAUSE_REF_WPM, wordPauseMs, type BotProfileId } from '../../src/Bot.js';
import { Room } from '../../src/Room.js';
import { loadWordLists } from '../../src/words.js';
import { type BotInternals, NO_SINK, botDuel, botVsPassive, near, scriptedDuel } from '../support/duel.js';
import { SEED, fixedMap } from '../support/seed.js';

/**
 * Spec v2.11.1 §4: simulated rtt. v2.23.1: the statistical checks (proactive moves per 30 s, in-word
 * speed, the next word after a miss, the ult delay) are gone; the full matches check the "never" and
 * "eventually" sides of them (botInvariants).
 */
test('bot: simulated rtt', () => {
  // 4. Simulated rtt: every human-bot submit reaches the server rtt/2 after it was pressed
  //    (the client timestamp is the press; bots act on 50 ms ticks, so 30 ms arrives on the next
  //    tick); keystrokes are not delayed. Optimal has no rtt.
  for (const profile of ['human', 'human2', 'optimal'] as const) {
    const t = botVsPassive(50, 'wand', profile);
    const half = BOT_PROFILES[profile].body.rttMs / 2;
    const lags: number[] = [];
    const orig = t.room.handleSubmit.bind(t.room);
    t.room.handleSubmit = (pid: string, raw: unknown, cts: number, now?: number) => {
      if (pid === t.B.id) lags.push((now ?? Date.now()) - cts);
      orig(pid, raw, cts, now);
    };
    t.step(40_000);
    assert(lags.length >= 10, `${profile} bot submitted only ${lags.length} times`);
    for (const lag of lags) {
      assert(lag >= half && lag < half + TICK_MS, `${profile} bot submit arrived ${lag} ms after the press (rtt/2 = ${half})`);
    }
    const shots = t.events.filter((e) => e.m.t === 'shot' && e.m.shot.pid === t.B.id);
    assert(shots.every((e) => e.m.t === 'shot' && e.m.shot.launchAt === e.at), 'shots launch on arrival');
    console.log(`rtt: ${profile} bot ${lags.length} submits, arrival − press ${Math.min(...lags)}–${Math.max(...lags)} ms`);
    t.room.close();
  }
  console.log('v2.11.1 bot scenarios ok');
});

/**
 * Spec v2.32.5: the human2 policy picks the next word from a fitted model. Eight bot-vs-bot duels end, the bots shoot,
 * teleport on their own (there is no stay budget) and fire ultimates (only at full rage, the policy never draws one
 * otherwise), and every stored player row carries the profile id.
 */
test('bot: human2 policy', () => {
  const p = BOT_PROFILES.human2;
  assert(p.brain.policy && p.brain.stayMs === null, 'human2 has a policy and no stay budget');
  assert(BOT_PROFILES.human.brain.policy === null && BOT_PROFILES.optimal.brain.policy === null, 'the other profiles keep their rules');
  let shots = 0;
  let teleports = 0;
  let ults = 0;
  let ended = 0;
  const words = loadWordLists().std;
  for (let g = 0; g < 8; g++) {
    let now = 9_000_000 + g * 1_000_000;
    let rec: MatchRecord | null = null;
    const room = new Room(`h2-${g}`, 'duel', words, now, { botProfile: 'human2', onRecord: (r) => (rec = r) });
    room.addBot(50, g % 2 ? 'fire' : 'frost', now, true);
    room.addBot(50, g % 3 ? 'wand' : 'vine', now, true);
    for (let i = 0; i < 20_000 && !rec; i++) {
      now += TICK_MS;
      room.tick(now);
    }
    room.close();
    if (!rec) continue;
    ended++;
    const r = rec as MatchRecord;
    for (const pl of r.players) {
      assert(pl.botProfile === 'human2', `player row carries the profile id (${pl.botProfile})`);
      shots += pl.shots;
      teleports += pl.teleports;
      ults += pl.ults;
    }
  }
  assert(ended === 8, `all 8 human2 duels ended (${ended})`);
  assert(shots > 40 && teleports > 20, `human2 bots shoot and move (${shots} shots, ${teleports} teleports)`);
  console.log(`human2 policy ok — 8 duels: ${shots} shots, ${teleports} teleports, ${ults} ultimates`);
});

/** Spec v2.17.2 §2: pause floor, bots see a renamed island before typing it, `Island.renamedAt`. */
test('bot: pause floor and rename perception', () => {
  const human = BOT_PROFILES.human;
  const optimal = BOT_PROFILES.optimal;
  const lo = () => 0;
  const hi = () => 1;
  // 1. Pause scaling, floor and cap (pure function, v2.21.3; log-normal since v2.33.4): `pauseMs × PAUSE_REF_WPM / wpm`,
  //    within [PAUSE_MIN_MS, PAUSE_MAX_MS]. v2.33.4: the calibrated body is human2's; the live human keeps the uniform pause.
  {
    const cal = BOT_PROFILES.human2;
    assert(wordPauseMs(human.body, PAUSE_REF_WPM, lo) === 450 && wordPauseMs(human.body, PAUSE_REF_WPM, hi) === 750, 'human: uniform pause 450–750 at the reference WPM');
    assert(wordPauseMs(human.body, 20, hi) === 750 * 2.5, 'human: the uniform pause is not capped');
    const atMedian = (p: typeof cal, wpm: number) => {
      let k = 0;
      return wordPauseMs(p.body, wpm, () => (k++ % 2 === 0 ? 0.5 : 0.25)); // z = 0: the median
    };
    const med = cal.body.pauseMs.median;
    const cap = (v: number) => Math.min(PAUSE_MAX_MS, Math.max(PAUSE_MIN_MS, v));
    const s50 = atMedian(cal, PAUSE_REF_WPM);
    assert(near(s50, med, 1e-6), `pause median at the reference WPM ${s50} is pauseMs.median ${med}`);
    const s20 = atMedian(cal, 20);
    assert(near(s20, cap(med * 2.5), 1e-6), `20 WPM pause median ${s20} should be 2.5 × pauseMs.median, capped`);
    const s85 = atMedian(cal, 85);
    assert(near(s85, cap((med * 50) / 85), 1e-6), `85 WPM pause median ${s85} should be 50/85 × pauseMs.median`);
    assert(atMedian(optimal, PAUSE_REF_WPM) === PAUSE_MIN_MS, 'optimal pauseMs is clamped to the floor');
    assert(PAUSE_MAX_MS < PAUSE_MS, 'the pause cap is under PAUSE_MS');
    // No word pause at any ladder tier is long enough to be cut from the measured wpm; only idle is.
    for (const wpm of WPM_LADDER) {
      let min = Infinity;
      let max = 0;
      for (let i = 0; i < 2000; i++) {
        const v = wordPauseMs(cal.body, wpm);
        min = Math.min(min, v);
        max = Math.max(max, v);
      }
      assert(min >= PAUSE_MIN_MS && max < PAUSE_MS, `${wpm} WPM pause ${Math.round(min)}–${Math.round(max)} ms must be within [${PAUSE_MIN_MS}, ${PAUSE_MS})`);
    }
    assert(cal.body.idle.ms[0] > PAUSE_MS, 'idle stretches stay over PAUSE_MS (never typing time)');
    console.log(`word pause median: 20 WPM ${Math.round(s20)} ms, 50 WPM ${s50} ms, 85 WPM ${Math.round(s85)} ms`);
  }

  const seeMin = human.body.rttMs / 2 + human.body.perceiveMs[0];

  // 2. Event stream: a word's first key on an island is never earlier than the island's last
  //    rename + rtt/2 + perceiveMs[0] (old names typed in grace are skipped).
  {
    let checked = 0;
    let closest = Infinity;
    // v2.23.1: 20 matches from this run's seed (SEED + i), not a fixed list.
    for (let i = 0; i < 20; i++) {
      const seed = SEED + i;
      const { events } = botDuel(seed, { ...NO_SINK, botProfile: 'human' }, [85, 'wand', 85, 'fire']);
      const lastRename = new Map<number, number>();
      const renames: { t: number; island: number }[] = [];
      /** Per pid: time of the latest key that turned an empty buffer into a non-empty one. */
      const firstKey = new Map<string, number>();
      for (const e of events) {
        if (e.type === 'rename') renames.push({ t: e.t, island: e.island });
        if (e.type === 'input' && e.len > 0 && e.len - e.delta === 0) firstKey.set(e.pid, e.t);
        if (e.type !== 'submit') continue;
        const tKey = firstKey.get(e.pid);
        firstKey.delete(e.pid);
        if (e.outcome !== 'ok' || e.island === undefined || e.old || tKey === undefined) continue;
        lastRename.clear();
        for (const r of renames) if (r.t <= tKey) lastRename.set(r.island, r.t);
        // Never renamed: renamedAt 0 is long before play (event times count from the start).
        const tRen = lastRename.get(e.island);
        if (tRen === undefined || tKey < tRen) continue;
        checked++;
        closest = Math.min(closest, tKey - tRen);
        assert(tKey >= tRen + seeMin, `seed ${seed} (SEED=${SEED}): ${e.pid} typed island ${e.island} ${tKey - tRen} ms after its rename (< ${seeMin})`);
      }
    }
    assert(checked > 100, `only ${checked} words checked`);
    console.log(`rename perception: ${checked} words, closest first key ${Math.round(closest)} ms after the rename (min ${seeMin})`);
  }

  // 3. One scenario: a passive player's island is renamed; an 85 WPM human bot types no prefix
  //    of the new name until rtt/2 + perceiveMs[0] later. The rename comes the tick the bot's
  //    shot at it arrives (the bot is between words, so only this rule can hold it back).
  //    v2.23.1: one run on a fixed map (it was 10 seeds); test 2 covers the random matches.
  {
    const t = botVsPassive(85, 'wand', 'human', fixedMap());
    const Y = t.room.islands[t.A.islandId]!;
    t.step(500);
    const shotNow = () => t.events.some((e) => e.at === t.clock.now && e.m.t === 'shot' && e.m.shot.pid === t.B.id && e.m.shot.to === Y.id);
    for (let i = 0; i < 1000 && !shotNow(); i++) t.step(TICK_MS);
    assert(shotNow(), 'fixture: the bot never shot the passive player');
    const t0 = t.clock.now;
    t.room.renameIsland(Y, t0);
    assert(Y.renamedAt === t0, 'renameIsland sets renamedAt');
    const others = () => [...t.room.islands.filter((i) => i !== Y).map((i) => i.name), ...t.room.islands.flatMap((i) => liveGraceNames(i, t.clock.now))];
    while (t.clock.now + TICK_MS < t0 + seeMin) {
      t.step(TICK_MS, () => {
        const typed = caseKey(t.B.input);
        // A prefix shared with another current or old name may be a different word.
        if (!typed || others().some((n) => n.startsWith(typed))) return;
        assert(!Y.name.startsWith(typed), `bot typed "${typed}" of the new name ${t.clock.now - t0} ms after the rename`);
      });
    }
    t.room.close();
  }
  console.log('rename perception scenario ok');

  // 4. The snapshot carries renamedAt, equal to the rename message's `at`.
  {
    const t = scriptedDuel('wand', 'wand');
    const Y = t.room.islands[t.B.islandId]!;
    assert(Y.renamedAt === 0, 'islands start with renamedAt 0');
    t.step(200);
    t.submit(t.A, Y.name);
    const msg = t.ca.all('rename').at(-1);
    assert(msg && msg.islandId === Y.id, 'shot should rename the island');
    const snap = JSON.parse(JSON.stringify(t.room.snapshot(t.clock.now))) as ReturnType<Room['snapshot']>;
    assert(snap.islands[Y.id]!.renamedAt === msg.at, `snapshot renamedAt ${snap.islands[Y.id]!.renamedAt} ≠ rename at ${msg.at}`);
    assert(snap.islands.filter((i) => i.id !== Y.id).every((i) => i.renamedAt === 0), 'untouched islands keep renamedAt 0');
    t.room.close();
  }
  console.log('v2.17.2 scenarios ok');
});

/**
 * Spec v2.18.4 §3: the bot follows a freeze up at once; the frost bot chains its bolts by the
 * enemy's stacks; the ultimate still follows ultDue only. In `botVsPassive` the bot is `t.B`
 * (the spec's A) and the passive human is `t.A` (the spec's B).
 */
test('bot: frost follow-up, chain and ultimate timing', () => {
  type T = ReturnType<typeof botVsPassive>;
  const inner = (t: T) => t.b as unknown as BotInternals;
  /** Every tick: no rage (no ultimate) and no proactive move. */
  const calm = (t: T) => () => {
    t.B.rage = 0;
    inner(t).stayUntil = Infinity;
  };
  /** v2.23.1: the bot against the passive player on a fixed map, no typos, 500 ms in, calm. */
  const start = (weapon: WeaponId, profile: BotProfileId = 'human') => {
    const t = botVsPassive(50, weapon, profile, fixedMap());
    (t.b as unknown as { accuracy: number }).accuracy = 1;
    t.step(500, calm(t));
    return t;
  };
  /** Stops the bot between words (nothing in flight, no word, never picks one, never moves unprovoked). */
  const hold = (t: T) => {
    const b = inner(t);
    while (b.inFlight || b.buffer !== '') t.step(TICK_MS, calm(t));
    b.resetWord();
    b.nextAt = Infinity;
    b.stayUntil = Infinity;
  };
  /** Lets a held bot pick its next word; returns it as soon as it is picked. */
  const nextWord = (t: T) => {
    const b = inner(t);
    b.nextAt = t.clock.now;
    const end = t.clock.now + 3000;
    while (!b.target && t.clock.now < end) t.step(TICK_MS);
    assert(b.target, 'the bot picked no word within 3 s');
    return { upper: b.upper, why: b.why, channeling: t.A.teleportTo !== null };
  };
  /** Full rage with the ult delay over (`ultIn` 0) or still running. */
  const fullRage = (t: T, ultIn: number) => {
    t.B.rage = RAGE_MAX;
    t.step(TICK_MS); // trackRage rolls ultAt
    inner(t).ultAt = t.clock.now + ultIn;
  };
  /** The passive player starts a teleport channel to an empty island. */
  const channel = (t: T) => {
    const dest = t.room.islands.find((i) => i.ownerId === null)!;
    t.room.handleSubmit(t.A.id, dest.name, t.clock.now, t.clock.now);
    assert(t.A.teleportTo === dest.id, 'the passive player should be channeling');
  };

  // 1. Follow-up: a frost bot between words whose third bolt freezes the enemy starts its next word
  //    within rtt/2 + perceiveMs of the freeze (+ two ticks: one to reach the follow-up time, one
  //    because the word is picked on that tick and its first key goes out on the next).
  //    v2.23.1: scripted instead of six freezes collected over seeds — the bot is held between words
  //    (it would never type again on its own), the enemy pinned at two stacks, and the bot's third
  //    bolt is sent for it and lands two ticks later.
  {
    const human = BOT_PROFILES.human;
    const t = start('frost');
    const b = inner(t);
    hold(t);
    t.A.frostStacks = FROST_STACKS_TO_FREEZE - 1;
    t.A.frostDecayAt = t.clock.now + 60_000;
    t.room.handleSubmit(t.B.id, t.room.islands[t.A.islandId]!.name, t.clock.now, t.clock.now);
    const sh = t.room.shots.at(-1);
    assert(sh && sh.pid === t.B.id, 'fixture: the bot\'s scripted bolt flies');
    sh.arriveAt = t.clock.now + 2 * TICK_MS;
    let freezeAt = 0;
    let firstKey = 0;
    t.room.onEvent = (m) => {
      if (m.t === 'freeze' && m.pids.includes(t.A.id) && m.byPid === t.B.id) {
        assert(!b.target && b.buffer === '' && !b.inFlight, 'fixture: the bot is between words when the freeze lands');
        freezeAt = t.clock.now;
      } else if (m.t === 'typing' && m.pid === t.B.id && m.text.length === 1 && freezeAt && !firstKey) firstKey = t.clock.now;
    };
    const bound = human.body.rttMs / 2 + human.body.perceiveMs[1] + 2 * TICK_MS;
    const end = t.clock.now + 3000;
    while (!firstKey && t.clock.now < end) t.step(TICK_MS, () => (t.B.rage = 0));
    assert(freezeAt, 'fixture: the third stack should freeze the enemy');
    assert(firstKey && firstKey - freezeAt <= bound, `frost bot follow-up: first key ${firstKey ? firstKey - freezeAt : 'never'} ms after the freeze (bound ${bound})`);
    console.log(`freeze follow-up: first key ${firstKey - freezeAt} ms after the freeze (bound ${bound})`);
    t.room.close();
  }

  // 2. A word being typed is not interrupted: the bot is typing a teleport when the enemy is frozen
  //    (pre-arranged) → the same word is finished and the teleport begins.
  {
    const t = start('frost');
    const b = inner(t);
    hold(t);
    b.stayUntil = t.clock.now; // a proactive move is due
    b.nextAt = t.clock.now;
    let guard = 0;
    while (!(b.why === 'move' && b.buffer.length >= 1) && guard++ < 100) t.step(TICK_MS, () => (t.B.rage = 0));
    assert(b.why === 'move' && b.buffer.length >= 1, 'fixture: the bot should be typing a move');
    const word = b.word;
    t.A.frozenUntil = t.clock.now + FROST_STACK_FREEZE_MS;
    let began = false;
    t.room.onEvent = (m) => {
      if (m.t === 'action' && m.pid === t.B.id && m.kind === 'teleportBegin') began = true;
    };
    const end = t.clock.now + 3000;
    while (!began && t.clock.now < end) {
      t.step(TICK_MS, () => (t.B.rage = 0));
      if (b.target) assert(b.word === word, `the move "${word}" was dropped for "${b.word}" when the enemy froze`);
    }
    assert(began, `the bot should finish its move "${word}" and begin the teleport`);
    t.room.close();
  }

  // 3–5, 7, 8. Frost chain (§1.3): the gap between a shot's submit and the next word's first key,
  //    with the enemy's stacks pinned before the shot (its bolt is still flying when the next word
  //    is picked — asserted). The human profile always idles 2.5 s here unless the chain cuts it. The next
  //    word waits for the renamed island anyway (v2.17.2 seeAt: rtt/2 + perceiveMs), so "no gap"
  //    means a first key within rtt/2 + perceiveMs + one tick, at the same island.
  const gapAfterShot = (weapon: WeaponId, stacks: number, profile: BotProfileId) => {
    let out = { gap: -1, same: false };
    const t = start(weapon, profile);
    const b = inner(t);
    hold(t);
    t.A.frostStacks = stacks;
    t.A.frostDecayAt = t.clock.now + 60_000;
    const island = t.A.islandId;
    let shotAt = 0;
    let shotId = -1;
    let flyingAtPick: boolean | null = null;
    t.room.onEvent = (m) => {
      if (m.t === 'shot' && m.shot.pid === t.B.id && !shotAt) {
        shotAt = t.clock.now;
        shotId = m.shot.id;
      } else if (m.t === 'typing' && m.pid === t.B.id && m.text.length === 1 && shotAt && out.gap < 0) {
        out = { gap: t.clock.now - shotAt, same: b.target?.id === island };
      }
    };
    b.nextAt = t.clock.now;
    // Two idle stretches and two words at most (v2.23.1: was 8 s).
    const end = t.clock.now + 15_000;
    while (out.gap < 0 && t.clock.now < end)
      t.step(TICK_MS, () => {
        t.B.rage = 0;
        if (shotAt && flyingAtPick === null && b.target) flyingAtPick = t.room.shots.some((s) => s.id === shotId);
      });
    assert(out.gap >= 0, `${profile} ${weapon} bot: no word after its shot (stacks ${stacks})`);
    assert(flyingAtPick, `fixture: ${profile} ${weapon} bot's bolt should still fly when its next word is picked`);
    t.room.close();
    return out;
  };
  {
    const human = BOT_PROFILES.human;
    const idle = human.body.idle;
    human.body.idle = { chance: 1, ms: [2500, 2500] };
    try {
      // v2.21.3: pauses and idle stretches run from the submit press, which is the shot's arrival
      // minus rtt/2 (rounded up to a tick): the gap measured from the shot can be that much shorter.
      const early = Math.ceil(human.body.rttMs / 2 / TICK_MS) * TICK_MS;
      // v2.33.4: the frost chain is the old live bot's (human) and optimal's only (these are the v2.32.13 checks).
      const seeMax = (p: BotProfileId) => BOT_PROFILES[p].body.rttMs / 2 + BOT_PROFILES[p].body.perceiveMs[1] + TICK_MS;
      // v2.33.4: the pause is log-normal, between PAUSE_MIN_MS and PAUSE_MAX_MS
      const lo = PAUSE_MIN_MS;
      const hi = PAUSE_MAX_MS;
      // 3. Two stacks: no pause, no idle, same island.
      const g2 = gapAfterShot('frost', 2, 'human');
      assert(g2.same && g2.gap <= seeMax('human'), `frost chain at 2 stacks: next first key ${g2.gap} ms after the shot (bound ${seeMax('human')}), same island ${g2.same}`);
      // 4. One stack: a pause, never an idle stretch.
      const g1 = gapAfterShot('frost', 1, 'human');
      assert(g1.gap >= lo - early && g1.gap <= Math.max(hi, seeMax('human')) + 2 * TICK_MS, `frost at 1 stack: next first key ${g1.gap} ms after the shot (pause ${lo}–${hi})`);
      // 5. No stacks: the idle stretch as before.
      const g0 = gapAfterShot('frost', 0, 'human');
      assert(g0.gap >= 2500 - early, `frost at 0 stacks: next first key ${g0.gap} ms after the shot (idle 2500)`);
      // 7. Wand / fire never chain: 2 stacks on the enemy, still the idle stretch.
      for (const w of ['wand', 'fire'] as const) {
        const gw = gapAfterShot(w, 2, 'human');
        assert(gw.gap >= 2500 - early, `${w} bot at 2 enemy stacks: next first key ${gw.gap} ms (should idle 2500)`);
      }
      // 8. Optimal chains too (its pause is 0–50 ms anyway): same island, within its seeAt wait.
      const go = gapAfterShot('frost', 2, 'optimal');
      assert(go.same && go.gap <= seeMax('optimal'), `optimal frost chain: ${go.gap} ms (bound ${seeMax('optimal')}), same island ${go.same}`);
      console.log(`frost chain: gap shot → next first key (ms): 2 stacks ${g2.gap} / 1 stack ${g1.gap} / 0 stacks ${g0.gap} / optimal ${go.gap}`);
    } finally {
      human.body.idle = idle;
    }
  }

  // 6. The ultimate follows ultDue only (§1.2 unchanged): a channeling enemy with the delay 5 s away
  //    → no CAPS; 2 stacks on the enemy with the delay over → CAPS. Frost, wand and fire alike.
  for (const weapon of ['frost', 'wand', 'fire'] as const) {
    {
      const t = start(weapon);
      hold(t);
      fullRage(t, 0);
      t.A.frostStacks = 2;
      t.A.frostDecayAt = t.clock.now + 8000;
      const w1 = nextWord(t);
      assert(w1.upper && w1.why === 'ult', `${weapon} bot: stacks on the enemy do not hold the ultimate (got ${w1.why})`);
      t.room.close();
    }
    {
      const t = start(weapon);
      hold(t);
      fullRage(t, 5000);
      channel(t);
      const w = nextWord(t);
      assert(w.channeling && !w.upper && w.why === 'shoot', `${weapon} bot: a channeling enemy does not trigger the ultimate (got ${w.why})`);
      t.room.close();
    }
  }

  // 6b. A frozen enemy (0 stacks), full rage, delay over → the ultimate.
  {
    const t = start('frost');
    hold(t);
    fullRage(t, 0);
    t.A.frozenUntil = t.clock.now + FROST_STACK_FREEZE_MS;
    t.A.frostStacks = 0;
    const w = nextWord(t);
    assert(w.upper && w.why === 'ult' && t.clock.now < t.A.frozenUntil, `frost bot: a frozen enemy → ultimate (got ${w.why})`);
    t.room.close();
  }

  console.log('v2.18.4 frost bot scenarios ok');
});

/** docs/SPEC-bot-dodger.md §3: a public fill bot of the live profile is the dodger with `dodgerChance`; another profile is kept. */
test('bot: fill bots are sometimes the dodger', () => {
  const words = loadWordLists().std;
  const profileOf = (room: Room) => {
    const entries = (room as unknown as { entries: Map<string, { bot?: { profile: { id: BotProfileId } } }> }).entries;
    return [...entries.values()].map((e) => e.bot?.profile.id);
  };
  const live = new Room('dodger-1', 'duel', words, 1_000_000, { ...NO_SINK, dodgerChance: 1 });
  live.seat([], 2, 1_000_000);
  assert.deepEqual(profileOf(live), ['dodger', 'dodger'], 'chance 1: every fill bot is the dodger');
  live.close();
  const never = new Room('dodger-0', 'duel', words, 1_000_000, { ...NO_SINK, dodgerChance: 0 });
  never.seat([], 2, 1_000_000);
  assert.deepEqual(profileOf(never), [LIVE_PROFILE, LIVE_PROFILE], 'chance 0: the live profile');
  never.close();
  const pinned = new Room('dodger-p', 'duel', words, 1_000_000, { ...NO_SINK, botProfile: 'human2', dodgerChance: 1 });
  pinned.seat([], 2, 1_000_000);
  assert.deepEqual(profileOf(pinned), ['human2', 'human2'], 'a pinned profile is never swapped');
  pinned.close();
});
