/**
 * docs/SPEC-pve-entrance.md, dev only (`import.meta.env.DEV` or a VITE_DEMO build, and `?fake=1` on the page's first load;
 * main.tsx imports this only then, so a production build has none of it): the player's way into the dungeon without the
 * server's half — the run gate talks to a fake player room in the page (the fake room of /dungeon?fake=1 behind the
 * appendix's player messages: `enter`, `abandon`, `resume`, `dgWelcome.run`, `dgEnd.award`), and `/api/me` gets a
 * `dungeon` (and is past its newcomer matches) kept in this tab. Like the server it stands in for, it works out the award
 * with shared `dungeonReward`; the pages only ever show what it sends.
 *
 * `?fake=1&award=0`: no `award` on any `dgEnd` (as a server writing nothing). `window.__runStub` (headless checks):
 * `win()` clears the run now, `lose()` fails it, `abort()` ends it 'aborted'; `book` is the fake progress.
 *
 * docs/SPEC-pve-flawless.md: `win()` is a flawless clear (no HP lost), `win(n)` a clear that lost n HP; a run the fake room
 * plays to its end is judged by its own `dmgTaken`. The fake account starts with `?cleared=woods-1,woods-2` cleared and
 * `?flawless=woods-1` flawless (comma lists; a flawless stage counts as cleared) — e.g. `?fake=1&flawless=woods-1,woods-2`
 * and then a flawless woods-3 grants `frame_woods`, which the fake account then owns (the frame picker shows it).
 *
 * docs/SPEC-pve-grimoire.md: the fake account has a grimoire too — the fake room's names the book holds are the whole book,
 * a third of them held to start with (at proficiencies from 1 to full); a run's words typed right (its bolts, teleports,
 * shields and ultimates) are added when it ends, `award.grimoire` says how many were new, the proficiency gained and the
 * words filled (§3), and `GET /api/me/grimoire` answers from it.
 */
import {
  GRIMOIRE_FULL,
  NO_COSMETICS,
  STAGES,
  WEAPON_IDS,
  DUNGEON_FLAWLESS,
  dungeonReward,
  flawlessFrame,
  grimoireWords,
  isFlawless,
  inGrimoire,
  levelOf,
  proficiency,
  progressionOf,
  stageOpen,
  type DungeonAward,
  type DungeonResult,
  type DungeonS2C,
  type DungeonStageProgress,
  type GrimoireBook,
  type GrimoireCount,
  type MeDungeon,
  type StageId,
} from '@typewizard/shared';
import type { Account, AccountState } from '../account/model.js';
import { api, type Me } from '../auth.js';
import { FAKE_TICK_MS, FakeDungeonRoom, WORDS } from './fakeRoom.js';
import type { GateOut, RunGate } from './runGate.js';

/** The fake account's side: XP, coins, each stage's record, its grimoire (word → times typed right). */
export interface FakeBook {
  xp: number;
  coins: number;
  stages: Record<StageId, DungeonStageProgress>;
  grimoire: Record<string, number>;
  /** docs/SPEC-pve-flawless.md: the stages cleared flawless, and the frames the fake account owns. */
  flawless: StageId[];
  frames: string[];
}

const STAGE_LIST = (v: string | null): StageId[] => (v ?? '').split(',').filter((id): id is StageId => Object.hasOwn(STAGES, id));

/** The fake grimoire's whole book: the fake room's names of the lengths the book holds. */
const BOOK_WORDS = new Set(grimoireWords(WORDS));

const freshBook = (xp: number, coins: number, cleared: readonly StageId[] = [], flawless: readonly StageId[] = []): FakeBook => ({
  xp,
  coins,
  stages: Object.fromEntries(
    (Object.keys(STAGES) as StageId[]).map((id) => [
      id,
      cleared.includes(id) || flawless.includes(id) ? { clearedAt: new Date().toISOString(), clears: 1, bestMs: 95_000 } : { clearedAt: null, clears: 0, bestMs: null },
    ]),
  ) as Record<StageId, DungeonStageProgress>,
  flawless: [...flawless],
  frames: [],
  // §3: some held words full already (a count past GRIMOIRE_FULL too), the rest part of the way
  grimoire: Object.fromEntries([...BOOK_WORDS].filter((_, i) => i % 3 === 0).map((w, i) => [w, [1, 2, 4, 7, GRIMOIRE_FULL, GRIMOIRE_FULL + 3][i % 6]!])),
});

/** The fake book as `GET /api/me/grimoire` answers it. */
function fakeGrimoire(book: FakeBook): GrimoireBook {
  const totals: Record<string, number> = {};
  for (const w of BOOK_WORDS) totals[w[0]!] = (totals[w[0]!] ?? 0) + 1;
  return { words: { ...book.grimoire }, totals };
}

/** The player path's messages over the fake room (one run at a time, like an account's). */
export class FakePlayerRoom {
  private room: FakeDungeonRoom;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stage: StageId | null = null;
  /** A run not ended yet. */
  live = false;
  private wavesCleared = 0;
  private playStartedAt = 0;
  private clearedAt = 0;
  private resumedNext = false;
  /** Monsters that were summoned (a welcome taking the tab back marks them with `from`). */
  private summoned = new Map<number, number>();
  /** docs/SPEC-pve-grimoire.md §1: this run's words typed right (lower case) and how many times. */
  private typed = new Map<string, number>();

  constructor(
    private readonly clock: () => number,
    private readonly emit: (m: DungeonS2C | { t: 'error'; code: string }) => void,
    readonly book: FakeBook,
    private readonly award: boolean,
    private readonly onChange: () => void,
    who: { nick: string; level: number },
  ) {
    this.room = new FakeDungeonRoom(clock, Math.random, (m) => this.fromRoom(m), { ...who, cosmetics: NO_COSMETICS });
  }

  private cleared(): string[] {
    return Object.entries(this.book.stages)
      .filter(([, p]) => p.clearedAt !== null)
      .map(([id]) => id);
  }

  receive(msg: GateOut): void {
    if (msg.t === 'input' || msg.t === 'submit') {
      if (this.live) this.room.receive(msg);
      return;
    }
    if (msg.t === 'resume') {
      if (this.live) this.welcomeBack();
      else this.emit({ t: 'error', code: 'no_seat' });
      return;
    }
    if (msg.op === 'abandon') {
      if (!this.live) return this.emit({ t: 'error', code: 'no_seat' });
      this.finish('abandoned');
      return;
    }
    // enter: a live run is taken back (whatever stage or staff), else the checks, then a new run
    if (this.live) return this.welcomeBack();
    if (!stageOpen(msg.stage, this.cleared())) return this.emit({ t: 'error', code: 'dungeon_locked' });
    this.stage = msg.stage;
    this.live = true;
    this.wavesCleared = this.playStartedAt = this.clearedAt = 0;
    this.summoned.clear();
    this.typed.clear();
    this.resumedNext = false;
    this.room.receive({ t: 'dungeon', op: 'start', stage: msg.stage, weapon: msg.weapon });
    this.timer ??= setInterval(() => this.room.tick(), FAKE_TICK_MS);
    this.onChange();
  }

  /** Dev: the server's drain ran out (`aborted`). */
  abort(): void {
    if (this.live) this.finish('aborted');
  }

  /** Dev (headless checks): HP to 0 — the fake room fails the run as a monster's blow would. */
  lose(): void {
    if (this.live) this.room.receive({ t: 'dungeon', op: 'set', hp: 0 });
  }

  /** Dev (headless checks): the run cleared now, every wave counted (as the last inscribed word would end it); `dmg` HP lost (0: flawless). */
  win(dmg = 0): void {
    const st = this.room.state;
    if (!this.live || !st) return;
    const wpm = this.room.wpm;
    this.room.receive({ t: 'dungeon', op: 'leave' });
    this.live = false;
    this.stop();
    const now = this.clock();
    this.wavesCleared = STAGES[this.stage!].waves.length;
    const ms = this.playStartedAt ? (this.clearedAt || now) - this.playStartedAt : 0;
    this.emit({ t: 'dgPhase', phase: 'cleared', phaseEndsAt: 0 });
    this.emit({
      t: 'dgEnd',
      result: 'cleared',
      ms,
      wave: STAGES[this.stage!].waves.length - 1,
      submits: 0,
      misses: 0,
      chars: 0,
      wpm,
      dmgTaken: dmg,
      ...(dmg === 0 ? { flawless: true as const } : {}),
      ...this.settle('cleared', ms, dmg),
    });
  }

  private welcomeBack(): void {
    const st = this.room.state;
    if (!st) return;
    const state = structuredClone(st);
    state.now = this.clock();
    state.playStartedAt = this.playStartedAt;
    state.clearedAt = this.clearedAt;
    for (const m of state.monsters) {
      const from = this.summoned.get(m.id);
      if (from !== undefined) m.from = from;
    }
    this.emit({ t: 'dgWelcome', state, run: { resumed: true } });
  }

  private fromRoom(m: DungeonS2C): void {
    switch (m.t) {
      case 'dgWelcome':
        return this.emit({ ...m, run: { resumed: this.resumedNext } });
      case 'dgPhase':
        if (m.phase === 'playing') this.playStartedAt = this.clock();
        if (m.phase === 'inscription') this.clearedAt = this.clock();
        break;
      case 'dgWaveCleared':
        this.wavesCleared++;
        break;
      case 'dgSpawn':
        if (m.from !== undefined) this.summoned.set(m.monster.id, m.from);
        break;
      // docs/SPEC-pve-grimoire.md §1: a bolt (an ultimate counts once, by its dgAction), a teleport, a shield, an ultimate
      case 'dgBolt':
        if (!m.bolt.ult) this.type(m.bolt.word);
        break;
      case 'dgAction':
        if (m.kind !== 'teleport') this.type(m.word);
        break;
      case 'dgEnd':
        this.live = false;
        this.stop();
        return this.emit({ ...m, ...this.settle(m.result, m.ms, m.dmgTaken) });
    }
    this.emit(m);
  }

  private finish(result: Extract<DungeonResult, 'abandoned' | 'aborted'>): void {
    const st = this.room.state;
    const wpm = this.room.wpm;
    this.room.receive({ t: 'dungeon', op: 'leave' });
    this.live = false;
    this.stop();
    const ms = this.playStartedAt ? this.clock() - this.playStartedAt : 0;
    this.emit({ t: 'dgEnd', result, ms, wave: st?.wave ?? -1, submits: 0, misses: 0, chars: 0, wpm, dmgTaken: 0, ...this.settle(result, ms) });
  }

  private type(word: string): void {
    const w = word.toLowerCase();
    this.typed.set(w, (this.typed.get(w) ?? 0) + 1);
  }

  private stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** What the server writes and sends: the reward (shared `dungeonReward`), the account around it, the stage's record. */
  private settle(result: DungeonResult, ms: number, dmgTaken = 0): { award?: DungeonAward } {
    const stage = this.stage!;
    const rec = this.book.stages[stage];
    const parts = dungeonReward(stage, { result, wavesCleared: this.wavesCleared, clearedBefore: rec.clearedAt !== null });
    const b = this.book;
    // docs/SPEC-pve-flawless.md §2, as the server's sink: the first flawless clear's coins in the run's, the chapter's frame
    const flawless = isFlawless(result, dmgTaken);
    const firstFlawless = flawless && !b.flawless.includes(stage);
    if (firstFlawless) b.flawless.push(stage);
    const flawlessCoins = firstFlawless ? DUNGEON_FLAWLESS.firstCoins : 0;
    const f = flawless ? flawlessFrame(stage, b.flawless) : null;
    const frame = f !== null && !b.frames.includes(f) ? f : null;
    if (frame !== null) b.frames.push(frame);
    const coins = parts.coins.total + flawlessCoins;
    const award: DungeonAward = {
      ...parts,
      xpBefore: b.xp,
      xpGain: parts.xp.total,
      xpAfter: b.xp + parts.xp.total,
      levelBefore: levelOf(b.xp),
      levelAfter: levelOf(b.xp + parts.xp.total),
      coinsBefore: b.coins,
      coinGain: coins,
      coinsAfter: b.coins + coins,
      ...(firstFlawless ? { firstFlawless: true as const, flawlessCoins } : {}),
      ...(frame !== null ? { frame } : {}),
    };
    b.xp = award.xpAfter;
    b.coins = award.coinsAfter;
    // docs/SPEC-pve-grimoire.md §1: every result's words are written (the book's words only); §3: what that added
    let fresh = 0;
    let gained = 0;
    let filled = 0;
    for (const [w, n] of this.typed) {
      if (!inGrimoire(w) || !BOOK_WORDS.has(w)) continue;
      const was = b.grimoire[w] ?? 0;
      if (!was) fresh++;
      b.grimoire[w] = was + n;
      gained += proficiency(was + n) - proficiency(was);
      if (proficiency(was) < GRIMOIRE_FULL && proficiency(was + n) >= GRIMOIRE_FULL) filled++;
    }
    this.typed.clear();
    award.grimoire = { ...grimoireCount(b), fresh, gained, filled };
    if (result === 'cleared') {
      b.stages[stage] = { clearedAt: rec.clearedAt ?? new Date().toISOString(), clears: rec.clears + 1, bestMs: rec.bestMs === null ? ms : Math.min(rec.bestMs, ms) };
    }
    this.onChange();
    return this.award ? { award } : {};
  }

  dungeon(): MeDungeon {
    const flawless = (Object.keys(STAGES) as StageId[]).filter((id) => this.book.flawless.includes(id));
    return { stages: structuredClone(this.book.stages), live: this.live ? this.stage : null, grimoire: grimoireCount(this.book), flawless };
  }
}

/** The map's key's numbers for the fake book (§3: proficiency over the book's words). */
function grimoireCount(book: FakeBook): GrimoireCount {
  const held = Object.values(book.grimoire).map(proficiency);
  return { known: held.length, total: BOOK_WORDS.size, points: held.reduce((a, p) => a + p, 0), full: held.filter((p) => p >= GRIMOIRE_FULL).length };
}

/** A made-up `/api/me` for a page with no account API (only the client running). */
function madeUpMe(book: FakeBook): Me {
  return {
    user: { id: 0, kind: 'guest', handle: 'Guest_FAKE', avatarUrl: null, createdAt: new Date().toISOString(), handleChangedAt: null },
    identities: [],
    sessions: [],
    handleRequired: false,
    progression: progressionOf(book.xp),
    inventory: { coins: book.coins, gems: 0, owned: [], equipped: NO_COSMETICS, weapons: [...WEAPON_IDS] },
    played: true,
    tutorialDone: true,
    newcomerLeft: 0,
  };
}

/** Resolves once the stub is in place (the fake room plugged into the gate, /api/me patched). */
export function installDevStub(gate: RunGate, account: Account | null): Promise<void> {
  const params = new URLSearchParams(location.search);
  let book: FakeBook | null = null;
  let room: FakePlayerRoom | null = null;
  /** What /api/me would say with the dungeon open: every value the account's store takes goes through this first. */
  const dress = (st: AccountState): AccountState => {
    if (!book || !room) return st;
    const base = st.me ?? (st.loaded && !st.enabled ? madeUpMe(book) : null);
    if (!base) return st;
    const me: Me = {
      ...base,
      newcomerLeft: 0,
      tutorialDone: true,
      dungeon: room.dungeon(),
      progression: { ...progressionOf(book.xp), ...(base.progression?.trophies !== undefined ? { trophies: base.progression.trophies, arena: base.progression.arena } : {}) },
      // docs/SPEC-pve-flawless.md §2: a frame the fake account was granted is owned
      ...(base.inventory ? { inventory: { ...base.inventory, coins: book.coins, owned: [...new Set([...base.inventory.owned, ...book.frames])] } } : {}),
    };
    return { ...st, me };
  };
  const patch = () => {
    if (account) account.state.set(account.state.get());
  };

  const start = () => {
    const me = account?.me ?? null;
    book = freshBook(me?.progression?.xp ?? 0, me?.inventory?.coins ?? 120, STAGE_LIST(params.get('cleared')), STAGE_LIST(params.get('flawless')));
    const queue: Parameters<RunGate['receive']>[0][] = [];
    const flush = () => {
      for (const m of queue.splice(0)) gate.receive(m, Date.now());
    };
    room = new FakePlayerRoom(
      () => Date.now(),
      (m) => {
        // as if from a socket: a microtask later, in order
        if (queue.push(m) === 1) queueMicrotask(flush);
      },
      book,
      params.get('award') !== '0',
      // the server would have written it: the next /api/me read has it (patched in at once here)
      () => patch(),
      { nick: me?.user.handle ?? 'You', level: levelOf(book.xp) },
    );
    const r = room;
    gate.use({ send: (m) => r.receive(m), now: () => Date.now(), up: () => true, ready: () => Promise.resolve(true) });
    (window as unknown as { __runStub?: unknown }).__runStub = { abort: () => r.abort(), win: (dmg?: number) => r.win(dmg), lose: () => r.lose(), book };
    // docs/SPEC-pve-grimoire.md §4: the book page reads the fake book
    const b = book;
    api.grimoire = () => Promise.resolve({ ok: true, status: 200, data: fakeGrimoire(b) });
    if (account) {
      // the store's own `set`, wrapped: a re-read /api/me (after a run) is dressed before any page sees it
      const store = account.state;
      const set = store.set.bind(store);
      store.set = (v) => set(dress(v));
      set(dress(store.get()));
    }
  };

  if (!account) return Promise.resolve(start());
  // a session first (as START would make one), then the stub on top of what /api/me says
  return account.ensureSession().then(start, start);
}
