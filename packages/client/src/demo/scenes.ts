import { NO_COSMETICS, RAGE_MAX, SHOP_BY_ID, type Cosmetics, type Island, type PlayerState, type SandboxBotAct, type SandboxC2S, type WeaponId, type WeaponSkinData } from '@typewizard/shared';
import type { GameClient } from '../client.js';

/** A sandbox command without its `t` (docs/SPEC-demo-sandbox.md §1.3). */
type Cmd = SandboxC2S extends infer U ? (U extends unknown ? Omit<U, 't'> : never) : never;

/** The staged scenes of /demo's Scenes tab (docs/SPEC-demo-sandbox.md §1.5), each a few sandbox commands and typed words. */
export type SceneId =
  | 'blockMe'
  | 'dodge'
  | 'burnMe'
  | 'freezeMe'
  | 'thaw'
  | 'thunderChase'
  | 'killMe'
  | 'kill'
  | 'win'
  | 'lose'
  | 'countdown'
  | 'shieldReadyMe'
  | 'ultReadyMe'
  | 'ultWarn'
  | 'rename'
  | 'vines1'
  | 'vines2'
  | 'vines3'
  | 'vines6'
  | 'vinesAll';

/** How long a scene waits for something to happen (game time, so a pause waits too) before it gives up. */
const GIVE_UP_MS = 6000;
/** The rhythm of a word played into the input (the old /demo's). */
const KEY_MS = 110;
const SPACE_MS = 140;

/**
 * docs/SPEC-starry-staff.md: what the /demo wizards wear, from the address: `?skin=<weapon skin id>` (on its weapon) and
 * `?outfit=<set>` (its hat and body); docs/SPEC-fx-slots.md: `?tele=<set>` and `?shield=<set>` (the teleport and shield effects) — to
 * look at looks that are not on sale yet. docs/SPEC-demo-sandbox.md §1.6: sent with `start`; both seats wear them.
 */
export function demoCosmetics(): Cosmetics {
  const q = new URLSearchParams(location.search);
  const c: Cosmetics = { ...NO_COSMETICS, weaponSkins: {} };
  const skin = q.get('skin');
  const it = skin && Object.hasOwn(SHOP_BY_ID, skin) ? SHOP_BY_ID[skin] : undefined;
  if (it?.kind === 'weaponSkin') c.weaponSkins[(it.data as WeaponSkinData).weapon] = it.id;
  const set = q.get('outfit');
  if (set && Object.hasOwn(SHOP_BY_ID, `hat_${set}`)) c.hat = `hat_${set}`;
  if (set && Object.hasOwn(SHOP_BY_ID, `body_${set}`)) c.body = `body_${set}`;
  const tele = q.get('tele');
  if (tele && Object.hasOwn(SHOP_BY_ID, `tele_${tele}`)) c.teleport = `tele_${tele}`;
  const shield = q.get('shield');
  if (shield && Object.hasOwn(SHOP_BY_ID, `shield_${shield}`)) c.shield = `shield_${shield}`;
  return c;
}

/**
 * /demo's hands (docs/SPEC-demo-sandbox.md §1.5): sandbox commands, words played key by key into the real input, and the
 * scenes made of them. Waits run on the game clock (Net.serverNow), so they stop while the sandbox is paused.
 * `stop()` (Reset, leaving) drops whatever is still running.
 */
export class Scenes {
  private typing: ReturnType<typeof setTimeout> | null = null;
  private readonly polls = new Set<ReturnType<typeof setInterval>>();

  constructor(
    private readonly client: GameClient,
    /** A fresh sandbox (`countdown`: through the real countdown). */
    private readonly restart: (countdown: boolean) => void,
  ) {}

  send(c: Cmd): void {
    this.client.sandboxSend({ t: 'sandbox', ...c } as SandboxC2S);
  }

  bot(act: SandboxBotAct): void {
    this.send({ op: 'bot', act });
  }

  stop(): void {
    if (this.typing) clearTimeout(this.typing);
    this.typing = null;
    for (const p of this.polls) clearInterval(p);
    this.polls.clear();
  }

  private now(): number {
    return this.client.net.serverNow();
  }

  private me(): PlayerState | undefined {
    return this.client.state.self;
  }

  private foe(): PlayerState | undefined {
    const s = this.client.state;
    return s.room?.players.find((p) => p.id !== s.selfId);
  }

  private islandOf(p: PlayerState | undefined): Island | undefined {
    return p ? this.client.state.island(p.islandId) : undefined;
  }

  /** True once `cond` holds; false after GIVE_UP_MS of game time. */
  private until(cond: () => boolean): Promise<boolean> {
    const end = this.now() + GIVE_UP_MS;
    return new Promise((resolve) => {
      const id = setInterval(() => {
        const ok = cond();
        if (!ok && this.now() < end) return;
        clearInterval(id);
        this.polls.delete(id);
        resolve(ok);
      }, 30);
      this.polls.add(id);
    });
  }

  private wait(ms: number): Promise<boolean> {
    const at = this.now() + ms;
    return this.until(() => this.now() >= at);
  }

  private key(k: string): void {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  }

  /**
   * Play a word into the real input, key by key, then Space (`submit` false: the letters only): the capsule, the sounds and
   * the submit all run as for your own keys. A word still being played is dropped.
   */
  typeWord(word: string, submit = true): Promise<void> {
    if (this.typing) clearTimeout(this.typing);
    this.key('Escape'); // drop whatever was half typed
    let i = 0;
    return new Promise((resolve) => {
      const step = () => {
        if (i < word.length) {
          this.key(word[i++]!);
          this.typing = setTimeout(step, KEY_MS);
          return;
        }
        this.typing = null;
        if (!submit) return resolve();
        this.typing = setTimeout(() => {
          this.typing = null;
          this.key(' ');
          resolve();
        }, SPACE_MS);
      };
      step();
    });
  }

  /** My shot (or ultimate, rage filled first) at the bot's island. */
  myShot(ult: boolean): void {
    const isl = this.islandOf(this.foe());
    if (!isl) return;
    if (ult) this.send({ op: 'set', who: 'me', rage: RAGE_MAX });
    void this.typeWord(ult ? isl.name.toUpperCase() : isl.name);
  }

  /** My own island's name in capitals: the self-cast ultimate (`rage` full), or with no rage the "rage not full" refusal. */
  myIslandCaps(rage: number): void {
    const isl = this.islandOf(this.me());
    if (!isl) return;
    this.send({ op: 'set', who: 'me', rage });
    void this.typeWord(isl.name.toUpperCase());
  }

  /** The nearest empty island to mine (where a teleport of mine goes). */
  private emptyIsland(): Island | undefined {
    const from = this.islandOf(this.me());
    const room = this.client.state.room;
    if (!from || !room) return undefined;
    const d = (i: Island) => Math.hypot(i.x - from.x, i.y - from.y);
    return room.islands.filter((i) => i.ownerId === null).sort((a, b) => d(a) - d(b))[0];
  }

  /**
   * `who` does it (Sounds tab: Audition as me / opponent), with staff `w` when given. Mine are sent as they are, no typing
   * (no key sounds over the one being listened to): the bot's island's name, my own for the shield, an empty island's
   * (any of them) for the teleport.
   */
  async act(who: 'me' | 'bot', a: 'shot' | 'ult' | 'shield' | 'teleport', w?: WeaponId): Promise<void> {
    if (w) this.send({ op: 'set', who, weapon: w });
    if (who === 'bot') return this.bot(a);
    const empty = this.client.state.room?.islands.filter((i) => i.ownerId === null) ?? [];
    const isl = a === 'shot' || a === 'ult' ? this.islandOf(this.foe()) : a === 'shield' ? this.islandOf(this.me()) : empty[Math.floor(Math.random() * empty.length)];
    if (!isl) return;
    if (a === 'ult') this.send({ op: 'set', who: 'me', rage: RAGE_MAX });
    this.client.net.send({ t: 'submit', text: a === 'ult' ? isl.name.toUpperCase() : isl.name, cts: Date.now() });
  }

  /** Until the bot has nothing in the air. */
  private botShotsLanded(): Promise<boolean> {
    const id = this.foe()?.id;
    return this.until(() => !this.client.state.shots().some((s) => s.pid === id));
  }

  /** `by`: who attacks in the scenes that have an attacker (burn, freeze, thaw) — the bot on the Scenes tab, "Audition as" on the Sounds tab. */
  async run(id: SceneId, by: 'me' | 'bot' = 'bot'): Promise<void> {
    switch (id) {
      case 'blockMe': {
        // My shield goes up (my own island's name), then the bot's bolt lands on it.
        const isl = this.islandOf(this.me());
        if (!isl) return;
        await this.typeWord(isl.name);
        if (await this.until(() => (this.me()?.shieldUntil ?? 0) > this.now())) this.bot('shot');
        return;
      }
      case 'dodge': {
        // The empty island's name is typed first and sent the moment the bot fires: the 0.3 s channel beats any bolt but
        // the thunder staff's (100 ms), so it lands on nobody — typing the whole word after the shot would be too slow.
        const to = this.emptyIsland();
        if (!to) return;
        await this.typeWord(to.name, false);
        this.bot('shot');
        this.key(' ');
        return;
      }
      case 'burnMe':
        // A fire bolt lights the island it lands on (unless a shield blocks it).
        return this.act(by, 'shot', 'fire');
      case 'freezeMe':
        // Two stacks on the victim, then the third frost bolt freezes.
        this.send({ op: 'set', who: by === 'bot' ? 'me' : 'bot', frostStacks: 2 });
        return this.act(by, 'shot', 'frost');
      case 'thaw': {
        // …and a bolt while frozen shatters the ice.
        await this.run('freezeMe', by);
        const victim = () => (by === 'bot' ? this.me() : this.foe());
        if (await this.until(() => (victim()?.frozenUntil ?? 0) > this.now())) await this.act(by, 'shot');
        return;
      }
      case 'thunderChase': {
        // The thunder ultimate marks me; I jump at once (typing + channel < its 2 s) and the strike follows.
        this.send({ op: 'set', who: 'bot', weapon: 'thunder' });
        this.bot('ult');
        const to = this.emptyIsland();
        if (to) await this.typeWord(to.name);
        return;
      }
      case 'killMe':
        return this.send({ op: 'set', who: 'me', hp: 0 });
      case 'kill':
        return this.send({ op: 'set', who: 'bot', hp: 0 });
      case 'win':
        return this.send({ op: 'end', winner: 'me' });
      case 'lose':
        return this.send({ op: 'end', winner: 'bot' });
      case 'countdown':
        return this.restart(true);
      case 'shieldReadyMe':
        return this.send({ op: 'set', who: 'me', shieldCdMs: 500 });
      case 'ultReadyMe':
        // Full already: empty first, so the HUD and ultReady see it fill.
        if ((this.me()?.rage ?? 0) >= RAGE_MAX) {
          this.send({ op: 'set', who: 'me', rage: 0 });
          await this.wait(150);
        }
        return this.send({ op: 'set', who: 'me', rage: RAGE_MAX });
      case 'ultWarn':
        // The warning sounds when the opponent starts typing capitals: the bot, its rage full, types them and never sends
        // them (`caps` again takes them back, so the next press makes a new start).
        if (this.foe()?.input) {
          this.bot('caps');
          await this.wait(150);
        }
        return this.bot('caps');
      case 'rename': {
        const isl = this.islandOf(this.foe());
        if (isl) this.send({ op: 'rename', islandId: isl.id });
        return;
      }
      case 'vines1':
      case 'vines2':
      case 'vines3':
      case 'vines6': {
        // Vine seeds on my island, one after another (each waits for the last to land).
        this.send({ op: 'set', who: 'bot', weapon: 'vine' });
        for (let n = Number(id.slice(5)); n > 0; n--) {
          this.bot('shot');
          if (!(await this.until(() => this.client.state.shots().some((s) => s.pid === this.foe()?.id)))) return;
          if (!(await this.botShotsLanded())) return;
        }
        return;
      }
      case 'vinesAll':
        this.send({ op: 'set', who: 'bot', weapon: 'vine' });
        this.bot('ult');
        return;
    }
  }
}
