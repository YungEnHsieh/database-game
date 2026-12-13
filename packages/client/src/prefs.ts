import {
  clampBotWpm,
  parseBotWeapon,
  parseWeapon,
  parseWordListPick,
  type AccountSettings,
  type GameMode,
  type WeaponId,
  type WordListPick,
} from '@typewizard/shared';
import { applyLocale, detectLocale, parseLocale, type Locale } from './i18n/index.js';
import { avatarSrc } from './avatars.js';
import { Store } from './ui/store.js';

export interface LobbyPrefs {
  nick: string;
  mode: GameMode;
  weapon: WeaponId;
  /**
   * The lobby's mode (docs/SPEC-ranked-season.md §5: 一般賽 / 排位賽; docs/SPEC-pve-entrance.md §1.3: and 副本), remembered in
   * this browser (`tw.lobbyMode`).
   */
  lobbyMode: LobbyModePref;
}

/** docs/SPEC-pve-entrance.md §1.3 (appendix, decision 18): the lobby's mode, three ways. */
export type LobbyModePref = 'casual' | 'ranked' | 'dungeon';

/**
 * The stored lobby mode: `tw.lobbyMode` when it is one of the three, else the older `tw.ranked` ('1' → ranked, anything
 * else → casual). Whether the mode can be played now (a season running, the dungeon open) is the lobby's to decide.
 */
export function parseLobbyMode(stored: string | null, oldRanked: string | null): LobbyModePref {
  if (stored === 'casual' || stored === 'ranked' || stored === 'dungeon') return stored;
  return oldRanked === '1' ? 'ranked' : 'casual';
}

/** v2.19: the practice panel (and the custom list a host last typed), kept in localStorage. */
export interface PracticePrefs {
  /** null: not chosen yet — the panel proposes my recent average. */
  botWpm: number | null;
  botWeapon: WeaponId | 'random';
  /** v2.23: the list last picked (practice and a room host's card); custom = `text`. */
  list: Exclude<WordListPick, { kind: 'custom' }> | { kind: 'custom' };
  /** The custom list as typed. */
  text: string;
}

/**
 * What the lobby form holds: survives leaving the lobby page, and nick / weapon persist in
 * localStorage. FFA is hidden from the lobby (v2.6): a stored 'ffa' is ignored; only
 * ?mode=ffa selects it.
 */
export class Prefs {
  readonly lobby = new Store<LobbyPrefs>({ nick: '', mode: 'duel', weapon: 'wand', lobbyMode: 'casual' });
  /** The click-to-start overlay has closed (the lobby then focuses the nickname field). */
  readonly splashDone = new Store(false);
  /** v2.32.11: show the next-name tag under each plate (/settings; default off). */
  readonly nextName = new Store(false);
  /** docs/SPEC-avatar-picker.md: the avatar picked on /me (an `AVATARS` id; null = the default look); docs/SPEC-avatar-per-account.md: the account's. */
  readonly avatar = new Store<string | null>(null);
  /** docs/SPEC-dungeon-new-badge.md §1.3: the chapter map has been entered once in this browser (`tw.dungeonSeen`): the lobby's NEW tags for 副本 go away. */
  readonly dungeonSeen = new Store(false);
  /** v2.19: practice settings (bot speed, word list). */
  readonly practice = new Store<PracticePrefs>({ botWpm: null, botWeapon: 'random', list: { kind: 'std' }, text: '' });
  /**
   * v2.33: the interface language. Starts from `?lang=` (this page only), else `tw.lang` (only
   * ever written by `setLocale`, i.e. a choice the player made), else the browser's languages.
   */
  readonly locale: Store<Locale>;
  /** docs/SPEC-account-settings.md §1.3: the player changed lang / nextName here (main.tsx sends it to the account). */
  onAccountSetting: ((s: AccountSettings) => void) | null = null;

  /** `urlLang`: the page's `?lang=` (main.tsx), null when absent. */
  constructor(private readonly urlLang: string | null = null) {
    let stored: Locale | null = null;
    try {
      stored = parseLocale(localStorage.getItem('tw.lang'));
    } catch {
      /* storage unavailable */
    }
    const langs = typeof navigator !== 'undefined' ? navigator.languages ?? [navigator.language] : [];
    this.locale = new Store<Locale>(parseLocale(urlLang) ?? stored ?? detectLocale(langs));
    // First subscriber: non-Preact text (i18n.t) and <html lang> follow before any view re-renders.
    applyLocale(this.locale.get());
    this.locale.subscribe(applyLocale);
    try {
      this.set({ nick: localStorage.getItem('tw.nick') ?? '', weapon: parseWeapon(localStorage.getItem('tw.weapon')), lobbyMode: parseLobbyMode(localStorage.getItem('tw.lobbyMode'), localStorage.getItem('tw.ranked')) });
      this.nextName.set(localStorage.getItem('tw.nextName') === '1');
      this.dungeonSeen.set(localStorage.getItem('tw.dungeonSeen') === '1');
      this.avatar.set(avatarSrc(localStorage.getItem('tw.avatar')) ? localStorage.getItem('tw.avatar') : null);
      const pr = JSON.parse(localStorage.getItem('tw.practice') ?? 'null') as (Partial<PracticePrefs> & { custom?: unknown }) | null;
      if (pr && typeof pr === 'object') {
        // v2.19 kept `custom: true`; a custom pick is stored without its words (they are `text`).
        const raw = pr.custom === true ? { kind: 'custom' } : pr.list;
        const list = parseWordListPick(raw && typeof raw === 'object' && raw.kind === 'custom' ? { kind: 'custom', words: [] } : raw);
        this.practice.set({
          botWpm: typeof pr.botWpm === 'number' ? clampBotWpm(pr.botWpm) : null,
          botWeapon: parseBotWeapon(pr.botWeapon) ?? 'random',
          list: !list ? { kind: 'std' } : list.kind === 'custom' ? { kind: 'custom' } : list,
          text: typeof pr.text === 'string' ? pr.text.slice(0, 8192) : '',
        });
      }
    } catch {
      /* storage unavailable */
    }
  }

  /** v2.18.5 (/wizard): pick a weapon — remembered right away, not only when Play is pressed. */
  setWeapon(weapon: WeaponId): void {
    this.set({ weapon });
    store('tw.weapon', weapon);
  }

  /**
   * The lobby's mode picker: 一般賽 / 排位賽 (docs/SPEC-ranked-season.md §5) / 副本 (docs/SPEC-pve-entrance.md §1.3). `tw.ranked`
   * is kept up to date too, so a page of an older version still finds 排位賽.
   */
  setLobbyMode(lobbyMode: LobbyModePref): void {
    this.set({ lobbyMode });
    store('tw.lobbyMode', lobbyMode);
    store('tw.ranked', lobbyMode === 'ranked' ? '1' : '0');
  }

  /** docs/SPEC-dungeon-new-badge.md §1.3: the chapter map is up — remembered in this browser only (no server, no account). */
  markDungeonSeen(): void {
    if (this.dungeonSeen.get()) return;
    this.dungeonSeen.set(true);
    store('tw.dungeonSeen', '1');
  }

  setPractice(p: Partial<PracticePrefs>): void {
    const next = { ...this.practice.get(), ...p };
    this.practice.set(next);
    store('tw.practice', JSON.stringify(next));
  }

  /** docs/SPEC-avatar-picker.md: pick an avatar (null = back to the default look) — at once, and remembered (docs/SPEC-avatar-per-account.md: on the account too). */
  setAvatar(id: string | null): void {
    const ok = avatarSrc(id) ? id : null;
    this.avatar.set(ok);
    store('tw.avatar', ok ?? '');
    this.onAccountSetting?.({ avatar: ok });
  }

  setNextName(on: boolean): void {
    this.nextName.set(on);
    store('tw.nextName', on ? '1' : '0');
    this.onAccountSetting?.({ nextName: on });
  }

  /** v2.33: the player picked a language (/settings) — at once everywhere, and remembered. */
  setLocale(l: Locale): void {
    this.locale.set(l);
    store('tw.lang', l);
    this.onAccountSetting?.({ lang: l });
  }

  /**
   * docs/SPEC-account-settings.md §1.3, an account seen for the first time on this page: its
   * settings win (a `?lang=` page keeps showing its language); returns what the account lacks
   * but this browser chose, to upload. docs/SPEC-avatar-per-account.md §1.2: the avatar is the account's own — an account
   * without one gets the default, except that a pick this browser never tied to an account (no `tw.avatarOwner`) is uploaded once.
   */
  adoptAccount(s: AccountSettings, userId: number): AccountSettings {
    const up: AccountSettings = {};
    const lang = parseLocale(read('tw.lang'));
    if (s.lang) {
      store('tw.lang', s.lang);
      if (!parseLocale(this.urlLang)) this.locale.set(s.lang);
    } else if (lang) up.lang = lang;
    const next = read('tw.nextName');
    if (s.nextName !== undefined) {
      this.nextName.set(s.nextName);
      store('tw.nextName', s.nextName ? '1' : '0');
    } else if (next === '1' || next === '0') up.nextName = next === '1';
    const local = this.avatar.get();
    const avatar = s.avatar && avatarSrc(s.avatar) ? s.avatar : null;
    if (!avatar && local && read('tw.avatarOwner') === null) up.avatar = local;
    else if (avatar !== local) {
      this.avatar.set(avatar);
      store('tw.avatar', avatar ?? '');
    }
    store('tw.avatarOwner', String(userId));
    return up;
  }

  /** The results screen's "play again" (a public match): the lobby starts matchmaking as soon as it shows. */
  autoQueue = false;
  // docs/SPEC-newcomer-path.md §1.1: no `tw.tutorialSeen` any more — the account decides (Account.tutorialDone).

  set(p: Partial<LobbyPrefs>): void {
    this.lobby.set({ ...this.lobby.get(), ...p });
  }

  /** `?auto=1&nick=..&mode=..&weapon=..` (screenshots / dev). */
  prefill(nick: string | null, mode: string | null, weapon: string | null): void {
    if (nick) this.set({ nick: nick.slice(0, 12) });
    if (mode === 'duel' || mode === 'ffa') this.set({ mode });
    if (weapon) this.set({ weapon: parseWeapon(weapon) });
  }

  /** Play pressed by a guest: remember the form; returns the nickname to play under. */
  commit(): string {
    const p = this.lobby.get();
    const nick = p.nick.trim() || 'anon';
    try {
      localStorage.setItem('tw.nick', nick);
      localStorage.setItem('tw.mode', p.mode);
      localStorage.setItem('tw.weapon', p.weapon);
    } catch {
      /* ignore */
    }
    return nick;
  }

  /** v2.18: the remembered weapon is locked for this account → back to the wand (localStorage too). */
  resetWeapon(): void {
    this.setWeapon('wand');
  }

  /** A handle was set: it becomes the default nickname if the player logs out later. */
  rememberNick(nick: string): void {
    this.set({ nick });
    try {
      localStorage.setItem('tw.nick', nick);
    } catch {
      /* ignore */
    }
  }
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}
