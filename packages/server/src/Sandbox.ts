/**
 * docs/SPEC-demo-sandbox.md: /demo's sandbox room — the real `Room` / `combat` / `Bot`, me and one bot, with dev-only
 * cheats. One per connection (ws.ts makes it on the first `sandbox` message; only with SANDBOX=1). Three differences from
 * a match, all settings: no sink (nothing recorded, no XP, coins, quests or rating) and a respawning 24 h mode (§1.1);
 * the bot's AI off unless Auto fight (§1.2); a clock that can stand still (§1.4). Never in the Matchmaker or the
 * RoomDirectory, never `conn.room`: no queue, no one-seat-per-account, no room code, nobody else gets in.
 */
import {
  MATCH_INTRO_MS,
  MODES,
  RAGE_MAX,
  ROOM_BOT_WPM_DEFAULT,
  SHOP_BY_ID,
  TICK_MS,
  WEAPON_IDS,
  sanitizeCosmetics,
  type Cosmetics,
  type Island,
  type S2C,
  type SandboxBotAct,
  type WeaponId,
} from '@typewizard/shared';
import { Room, genId, type Client } from './Room.js';

const DAY_MS = 24 * 60 * 60_000;
const BOT_ACTS: readonly SandboxBotAct[] = ['shot', 'ult', 'selfUlt', 'shield', 'teleport', 'caps'];
/** Cosmetics on /demo are not checked against an inventory: anything in the catalog may be worn. */
const EVERYTHING = new Set(Object.keys(SHOP_BY_ID));

const isWeapon = (w: unknown): w is WeaponId => typeof w === 'string' && (WEAPON_IDS as readonly string[]).includes(w);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

export interface SandboxOptions {
  /** Real time (tests pass a fake one). */
  realNow?: () => number;
  /** Tick on a timer (default); tests call `tick()` themselves. */
  realtime?: boolean;
}

/** docs/SPEC-wind-staff.md §4: watch mode starts over this long after a death (time to see the kill). */
const WATCH_RESTART_MS = 1500;

export class Sandbox {
  room: Room | null = null;
  private me = '';
  private bot = '';
  /** §1.4: the clock stands at this (null: running) … */
  private frozenAt: number | null = null;
  /** … and runs this far behind real time. */
  private pausedTotal = 0;
  private auto = false;
  private god = false;
  /** docs/SPEC-wind-staff.md §4: watch mode's start (to begin again when someone dies), and when the death was seen. */
  private watchStart: Parameters<Sandbox['start']> | null = null;
  private deadSeenAt: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly realNow: () => number;
  private readonly realtime: boolean;

  constructor(
    private readonly client: Pick<Client, 'send'>,
    private readonly words: readonly string[],
    opts: SandboxOptions = {},
  ) {
    this.realNow = opts.realNow ?? Date.now;
    this.realtime = opts.realtime ?? true;
  }

  /** The room's clock (RoomOptions.clock). */
  readonly clock = (): number => this.frozenAt ?? this.realNow() - this.pausedTotal;

  /** One `sandbox` message (anything malformed is ignored whole). */
  handle(msg: Record<string, unknown>): void {
    switch (msg.op) {
      case 'start':
        if (isWeapon(msg.me) && isWeapon(msg.bot)) {
          const watch = typeof msg.watch === 'number' && msg.watch >= 10 && msg.watch <= 150 ? msg.watch : undefined;
          this.start(msg.me, msg.bot, msg.countdown === true, sanitizeCosmetics(msg.cosmetics, EVERYTHING), watch);
        }
        return;
      case 'pause':
        if (this.frozenAt === null) this.frozenAt = this.clock();
        return this.status();
      case 'resume':
        if (this.frozenAt !== null) {
          this.pausedTotal = this.realNow() - this.frozenAt;
          this.frozenAt = null;
        }
        return this.status();
      case 'auto':
      case 'god':
        if (typeof msg.on !== 'boolean') return;
        this[msg.op] = msg.on;
        this.room?.dev({ op: msg.op, on: msg.on }, this.clock());
        return this.status();
      case 'set': {
        const pid = msg.who === 'me' ? this.me : msg.who === 'bot' ? this.bot : null;
        if (!pid || !this.room || (msg.weapon !== undefined && !isWeapon(msg.weapon))) return;
        const f = { hp: num(msg.hp), rage: num(msg.rage), frostStacks: num(msg.frostStacks), shieldCdMs: num(msg.shieldCdMs) };
        for (const k of ['hp', 'rage', 'frostStacks', 'shieldCdMs'] as const) if (msg[k] !== undefined && f[k] === undefined) return;
        this.room.dev({ op: 'set', pid, ...f, weapon: msg.weapon as WeaponId | undefined }, this.clock());
        return;
      }
      case 'bot':
        if (BOT_ACTS.includes(msg.act as SandboxBotAct)) this.botAct(msg.act as SandboxBotAct);
        return;
      case 'rename': {
        const island = Number.isInteger(msg.islandId) ? this.room?.islandById(msg.islandId as number) : undefined;
        if (island && this.room?.phase === 'playing') this.room.renameIsland(island, this.clock());
        return;
      }
      case 'end':
        if (msg.winner === 'me' || msg.winner === 'bot') this.room?.dev({ op: 'end', winnerPid: msg.winner === 'me' ? this.me : this.bot }, this.clock());
        return;
    }
  }

  /** My own `ready` / `input` / `submit` (ws.ts routes them here while I have no match), on the sandbox's clock. */
  ready(): void {
    this.room?.handleReady(this.me, this.clock());
  }
  input(text: unknown, cts: number): void {
    this.room?.handleInput(this.me, text, cts, this.clock());
  }
  submit(text: unknown, cts: number): void {
    this.room?.handleSubmit(this.me, text, cts, this.clock());
  }

  /** The timer's step: nothing while paused (§1.4: the tick stops; the room's time stands). */
  tick(): void {
    if (this.room && this.frozenAt === null) this.room.tickSafely(this.clock());
    // docs/SPEC-wind-staff.md §4: watch mode — WATCH_RESTART_MS after either wizard dies, both start over at full HP
    const room = this.room;
    if (!room || !this.watchStart || this.frozenAt !== null) return;
    const now = this.clock();
    if (this.deadSeenAt === null) {
      if (room.players().some((p) => !p.alive)) this.deadSeenAt = now;
    } else if (now - this.deadSeenAt >= WATCH_RESTART_MS) {
      const args = this.watchStart;
      this.start(...args);
      this.room?.dev({ op: 'auto', on: true }, this.clock());
      this.auto = true;
      this.status();
    }
  }

  /** The room closes (connection gone, leaving /demo, a new `start`). */
  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const room = this.room;
    this.room = null;
    room?.close();
  }

  /** `watch`: docs/SPEC-wind-staff.md §4 — both seats bots of that WPM (my seat is played by the AI too; Auto runs both). */
  private start(me: WeaponId, bot: WeaponId, countdown: boolean, cosmetics: Cosmetics, watch?: number): void {
    this.close();
    this.watchStart = watch !== undefined ? [me, bot, countdown, cosmetics, watch] : null;
    this.deadSeenAt = null;
    this.frozenAt = null;
    this.pausedTotal = 0;
    this.auto = false;
    this.god = false;
    this.status(); // first: the client's clock follows before the welcome's times arrive
    const now = this.clock();
    // §1.1: duel's islands and layout; dead players respawn (the ffa rule) and the time limit is a day. The room "opened"
    // MATCH_INTRO_MS ago (/demo has no match intro to wait for); no countdown = a zero-length one.
    const cfg = { ...MODES.duel, respawn: true, durationMs: DAY_MS, countdownMs: countdown ? MODES.duel.countdownMs : 0 };
    const room = new Room(genId('s'), 'duel', this.words, now - MATCH_INTRO_MS, { clock: this.clock, cfg });
    const b = room.addBot(watch ?? ROOM_BOT_WPM_DEFAULT, bot, now, true);
    b.nick = 'Bot';
    b.cosmetics = { ...cosmetics, weaponSkins: { ...cosmetics.weaponSkins } };
    room.dev({ op: 'auto', on: false }, now);
    const seat: Client = { send: (m: S2C) => this.client.send(m), onRoomClosed: () => {}, meta: { clientId: null, userAgent: null, userId: null, level: 1 } };
    const [pid] = room.seat([{ client: seat, nick: 'You', weapon: me, cosmetics }], 0, now);
    this.room = room;
    this.me = pid!;
    this.bot = b.id;
    if (watch !== undefined) room.dev({ op: 'ai', pid: this.me, wpm: watch }, now);
    room.onClosed = () => {
      if (this.room !== room) return;
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      this.room = null;
    };
    if (!countdown) {
      room.handleReady(this.me, now);
      room.tickSafely(now);
    }
    if (this.realtime) {
      this.timer = setInterval(() => this.tick(), TICK_MS);
      this.timer.unref?.();
    }
  }

  /** §1.3: the bot submits what a player would type now — through the real handleInput / handleSubmit. */
  private botAct(act: SandboxBotAct): void {
    const room = this.room;
    const b = room?.getPlayer(this.bot);
    const me = room?.getPlayer(this.me);
    if (!room || !b || !me || room.phase !== 'playing') return;
    const now = this.clock();
    let island: Island | undefined;
    if (act === 'shot' || act === 'ult' || act === 'caps') island = room.islandById(me.islandId);
    else if (act === 'selfUlt' || act === 'shield') island = room.islandById(b.islandId);
    else {
      const from = room.islandById(b.islandId)!;
      const d = (i: Island) => Math.hypot(i.x - from.x, i.y - from.y);
      island = room.islands.filter((i) => i.ownerId === null).sort((x, y) => d(x) - d(y))[0];
    }
    if (!island) return;
    const caps = act === 'ult' || act === 'selfUlt' || act === 'caps';
    if (caps) room.dev({ op: 'set', pid: this.bot, rage: RAGE_MAX }, now);
    const word = caps ? island.name.toUpperCase() : island.name;
    // Typed, then sent (the bubble shows it; a teleport's intent lock counts from now, as for a player).
    if (act === 'caps') return room.handleInput(this.bot, b.input ? '' : word, now, now); // typed, never sent (the ultWarn sound)
    room.handleInput(this.bot, word, now, now);
    room.handleSubmit(this.bot, word, now, now);
  }

  private status(): void {
    this.client.send({ t: 'sandbox', paused: this.frozenAt !== null, pausedTotal: this.pausedTotal, frozenAt: this.frozenAt, auto: this.auto, god: this.god });
  }
}
