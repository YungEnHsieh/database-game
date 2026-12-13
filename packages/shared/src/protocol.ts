import type { GameMode, GuideMatch } from './constants.js';
import type { WeaponId } from './weapons.js';
import type { MatchAward, PlayerAward } from './progression.js';
import type { Cosmetics } from './cosmetics.js';
import type { WordListPick } from './words.js';
import type { DungeonC2S, DungeonS2C } from './dungeon.js';

/** A room is created once matchmaking is complete, so it starts in 'countdown'. */
export type Phase = 'countdown' | 'playing' | 'ended';

export interface Island {
  id: number;
  x: number;
  y: number;
  name: string;
  /** v2.24: the name this island takes at its next rename (shown under the plate; not accepted until then). */
  nextName: string;
  /**
   * Old names still accepted (submit, prefix highlights) while now < until
   * (v2.11: every rename pushes one; earlier ones are kept until they expire).
   * Oldest first; may be empty.
   */
  graceNames: GraceName[];
  /** Set while a player stands on the island (at most one per island). */
  ownerId: string | null;
  /** When the last occupant teleported away (intent lock), 0 if never. */
  vacatedAt: number;
  vacatedBy: string | null;
  /**
   * Scorch windows (v2.11): each burns from `from` to `until` and hurts everyone
   * but `by` (who is credited). Ended windows are dropped when a new one is added.
   */
  scorches: ScorchWindow[];
  /**
   * v2.31: vine layers per owner (one entry per owner, layers ≥ 1). They never fade and stay when
   * the owner leaves or dies; only a burn of VINE_BURN_CLEAR_MS clears the island. Older servers omit it.
   */
  vines: VineStack[];
  /** v2.17.2: server time of the last rename, 0 if never. Bots may not start typing the island before they could have seen it. */
  renamedAt: number;
}

export interface GraceName {
  name: string;
  until: number;
  /** v2.27: nobody stood on the island when this name was retired (a teleport or an empty-island ultimate renamed it). */
  vacant?: true;
}

export interface ScorchWindow {
  from: number;
  until: number;
  by: string;
}

/** v2.31: `layers` vine layers grown by `by`'s seeds on one island. */
export interface VineStack {
  by: string;
  layers: number;
}

export interface PlayerState {
  id: string;
  nick: string;
  isBot: boolean;
  weapon: WeaponId;
  islandId: number;
  /** Integer HP (damage over time is accumulated server-side and applied in whole points). */
  hp: number;
  /**
   * v2.16: HP cap = hpMaxFor(level at join) — the start and respawn HP. Older servers
   * do not send it: clients fall back to PLAYER_MAX_HP.
   */
  hpMax: number;
  /** scale-x10: attack (damage = scaledDamage(power, attack)); fixed at join for the whole match, like hpMax. */
  attack: number;
  alive: boolean;
  /** 0..RAGE_MAX, continuous. Full rage + CAPS island name = ultimate. */
  rage: number;
  /** Current typing buffer, case preserved — visible to everyone for prefix highlights. */
  input: string;
  /**
   * Server time the buffer went from empty to non-empty (v2.11 intent lock);
   * 0 while the buffer is empty.
   */
  inputStartedAt: number;
  stunnedUntil: number;
  /** docs/SPEC-wind-staff.md (trial): the wind staff's ultimate pins: no teleport until this server time (0: never). Older servers omit it. */
  pinnedUntil?: number;
  shieldUntil: number;
  /** The shield blocked a hit and broke; shieldUntil is now the short invulnerability window. */
  shieldBroken: boolean;
  shieldCdUntil: number;
  frozenUntil: number;
  /**
   * v2.20: who froze this player (the thaw shatter is credited to them); null when not
   * frozen. Kept after the freezer leaves. Older servers omit it.
   */
  frozenBy?: string | null;
  /** Frost stacks, 0..FROST_STACKS_TO_FREEZE-1. */
  frostStacks: number;
  /** When one stack fades (meaningless while frostStacks is 0). */
  frostDecayAt: number;
  respawnAt: number;
  /** Destination island while channeling a teleport, else null. */
  teleportTo: number | null;
  teleportAt: number;
  score: number;
  kills: number;
  deaths: number;
  /** v2.18: equipped cosmetics, fixed at join. Bots and sessionless players: NO_COSMETICS. Older servers omit it. */
  cosmetics?: Cosmetics;
  /** v2.29: level at join (bots: the level they were given) — the match intro shows it. Older servers omit it. */
  level?: number;
  /** docs/SPEC-trophies.md: trophies at join, for the match intro (a public duel's fill bot: near its player's). Absent: none shown. */
  trophies?: number;
  /**
   * v2.37 (vine staff): rooted at `since` (v2.39: landed or a shield / freeze / stun ended, standing still — no ultimate);
   * the owner's vines bite from `awakeAt` on. null: not rooted
   * (a teleport, shield, freeze, stun or death ends it). Older servers omit it.
   */
  rooted?: { since: number; awakeAt: number } | null;
  /** v2.39.2: a public-match human whose socket closed — the seat stays (still hit, still scored) until they reconnect. Older servers omit it (online). */
  offline?: boolean;
}

/** A projectile in flight. It targets the island, not the player. */
export interface Shot {
  id: number;
  pid: string;
  from: number;
  to: number;
  word: string;
  dmg: number;
  weapon: WeaponId;
  ult: boolean;
  /** v2.31: one of the vine ultimate's extra seeds (not the typed target): no rage for the shooter. */
  seed?: true;
  /** v2.33.6: a marking ultimate (`ult.markMs`): the player it strikes at `arriveAt`, on whatever island they are then. */
  markPid?: string;
  /**
   * docs/SPEC-star-staff.md: star `i` (0-based) of the `n` a word fired, submitted at `at` (server ms); it waits in the star
   * cluster above island `from` until `launchAt`.
   */
  burst?: { i: number; n: number; at: number };
  /**
   * docs/SPEC-wind-staff.md: a fan of wind `deg` wide blowing from island `from` towards `to` at `speed` world units a second
   * from `launchAt` until `endAt` (the map's far end); `arriveAt` is when its front reaches `to`.
   */
  gust?: { deg: number; speed: number; endAt: number };
  launchAt: number;
  arriveAt: number;
}

export interface RoomState {
  mode: GameMode;
  phase: Phase;
  /**
   * Server time (ms) at which the current phase ends. During 'countdown' before
   * the countdown has started this is the ready deadline (now + READY_TIMEOUT_MS).
   */
  phaseEndsAt: number;
  /** Server time the countdown started (everyone ready / ready timeout); 0 while still waiting. */
  countdownStartedAt: number;
  now: number;
  islands: Island[];
  players: PlayerState[];
  shots: Shot[];
  /** v2.29: this match's wordListId ('std', 'tier:4-4', 'custom'…) — the match intro shows it. Older servers omit it. */
  wordList?: string;
  /**
   * docs/SPEC-game-guide.md §1.1 (docs/SPEC-first-match-teaches.md §1.4): which game-guide match this is (the client shows its
   * one-line cue); absent otherwise.
   */
  guide?: GuideMatch;
}

/** `teleportCancel` (v2.13): a freeze landed while the teleport was channeling; the player stays. */
export type ActionKind = 'shield' | 'teleportBegin' | 'teleport' | 'teleportFail' | 'teleportCancel' | 'ult';
export type ShotResult = 'hit' | 'blocked' | 'dodged';
/**
 * Refused / rejected submits for the player concerned. `rageNotFull` (v2.8) is a
 * CAPS submit without full rage: unlike the others it also clears the buffer like a
 * miss (the `miss` event is broadcast as well; no stun since SPEC-caps-lock-hud). `ultOwnIsland`: CAPS
 * on your own island with full rage (buffer kept, no stun; v2.37: never sent — that is a self-cast ultimate now).
 * `rooted` (v2.37): a vine CAPS while already rooted (buffer kept, nothing happens; v2.39: never sent). `tutorialTarget` (v2.34.5): only the
 * client's /tutorial sends it — the word named an island other than the step's (nothing happened).
 */
/** docs/SPEC-wind-staff.md: `pinned` — a teleport typed while the wind staff's ultimate pins me. */
export type FeedbackKind = 'shieldCd' | 'frozen' | 'rageNotFull' | 'ultOwnIsland' | 'rooted' | 'tutorialTarget' | 'pinned';
/** PlayerRecord feedback keys: also the frost teleport lock removed in v2.13 (always 0 since; kept for old records). Never the tutorial's. */
export type RecordFeedbackKind = Exclude<FeedbackKind, 'tutorialTarget'> | 'teleportLocked';
/** `dev` (docs/SPEC-demo-sandbox.md): the sandbox set the HP to 0 (only ever in a sandbox room, which records nothing). */
export type DeathCause = 'shot' | 'scorch' | 'vine' | 'dev';

export interface RankEntry {
  pid: string;
  nick: string;
  weapon: WeaponId;
  score: number;
  kills: number;
  hp: number;
}

export interface ScorchItem {
  islandId: number;
  from: number;
  until: number;
}

export interface TickPlayer {
  id: string;
  hp: number;
  rage: number;
}

// ---------- Match log (v2.10, spec v2.10 §2) ----------

// v2.33.6: the profile ids live with the profiles (profiles/ids.ts).
import type { BotProfileId } from './profiles/ids.js';
/** A bot's profile as the match log keeps it: a BotProfileId, or 'guide' (GUIDE_PROFILE: the game guide's bot, docs/SPEC-game-guide.md §1.8). */
export type RecordBotProfile = BotProfileId | 'guide';
export type EndReason = 'kill' | 'time' | 'disconnect';
export type MatchResult = 'win' | 'loss' | 'draw';
export interface MedianP90 {
  median: number;
  p90: number;
}

/**
 * One player's row in the match log. Every key is always present; a field with
 * no data (or not applicable: `clientId` for a bot, `botWpm` for a human) is null.
 * Rates are fractions 0..1; times are ms.
 */
export interface PlayerRecord {
  pid: string;
  nick: string;
  human: boolean;
  /** Humans only. */
  clientId: string | null;
  /** Bots only. */
  botProfile: RecordBotProfile | null;
  botWpm: number | null;
  weapon: WeaponId;
  /** v2.16: level at join (bots: the level they were given) and the HP cap it gave. 1 / 150 before v2.16. */
  level: number;
  hpMax: number;
  /** scale-x10: attack at join (from the meta; absent on records from before it). */
  attack?: number;
  result: MatchResult;
  finalHp: number;
  kills: number;
  deaths: number;
  /** Humans only. */
  userAgent: string | null;
  rttMs: MedianP90 | null;
  /** When the player was seated, ms after the room opened (0 for a matched group). */
  joinedAtMs: number;
  /** Left (disconnected) before the end. */
  leftEarly: boolean;

  // typing
  /** Letters per typing time with pauses over 2 s removed (5 letters = 1 word). */
  wpm: number | null;
  /**
   * v2.21.2: letters per typing time counting only gaps between two letters of
   * the same word (≤ 2 s); the first letter of each word starts no gap. ≥ wpm.
   */
  wpmIntra: number | null;
  /** Letters per whole time in the match. */
  wpmRaw: number | null;
  /** Successful submits / all submits. */
  accuracy: number | null;
  keystrokes: number;
  backspaces: number;
  submits: number;
  /** Submits that matched no island (typos). */
  misses: number;
  /** First letter of a word → its submit. */
  wordMs: MedianP90 | null;
  feedback: Record<RecordFeedbackKind, number>;

  // offence
  shots: number;
  ults: number;
  ultsAtEmptyIsland: number;
  /** Outcomes of my projectiles: hit / blocked / target left before landing / fired at an empty island. */
  hits: number;
  blocked: number;
  dodged: number;
  empty: number;
  dmgDealt: number;
  dmgTaken: number;
  scorchDealt: number;
  scorchTaken: number;
  ultDmgDealt: number;
  /** docs/SPEC-coin-highlights-v2.md §1.5: enemies whose last HP an ultimate of mine took (absent on records from before it). */
  ultKills?: number;
  /** Time spent with full rage, ultimate not fired. */
  rageFullMs: number;
  /** SPEC-rage-skill: full-rage holds that ran out; only schema 9 matches have any (SPEC-rage-keep: full rage no longer drops). */
  rageDrops: number;

  // defence
  /** Enemy projectiles launched at my island. */
  incoming: number;
  /** Shot launched at me → my next submit (any), only samples within 3 s. */
  reaction: { median: number; p25: number; p75: number; samples: number } | null;
  /** Shares of `incoming`: left before landing / blocked / took the hit. */
  dodgeRate: number | null;
  shieldRate: number | null;
  ignoreRate: number | null;
  shieldsUsed: number;
  shieldBlocks: number;
  ultsBlocked: number;
  teleports: number;
  /** Teleports started while an enemy projectile was flying at me. */
  teleportsUnderFire: number;
  /** Time spent on one island (arrival → leaving / death / end). */
  stayMs: { median: number; max: number } | null;

  // frost
  /** Teleports started carrying 1 / 2 frost stacks. */
  stackLeave: { at1: number; at2: number };
  frozenByStacks: number;
  frozenByUlt: number;
  frozenMs: number;
  /** Frost teleport lock time; the lock was removed in v2.13 (always 0 since). */
  lockedMs: number;
  /**
   * Shatter damage dealt / taken (part of dmgDealt / dmgTaken; UI label 「擊碎」): the thaw shatter,
   * credited to whoever froze the victim (v2.20; before: the shooter), plus the v2.13–v2.19 third-stack shatter in old matches.
   */
  shatterDealt: number;
  shatterTaken: number;
  /** v2.13: my teleports cancelled by a freeze while channeling. */
  teleportsCancelled: number;
  /** v2.14: frozen enemies whose ice was shattered (v2.20: by any projectile, counted for whoever froze them) / times I was thawed that way. */
  thawsDealt: number;
  thawsTaken: number;

  // v2.31 thunder / vine (0 in matches from before v2.31)
  /** Thunder-ultimate stuns I landed / took, and the stunned time (ms, live ticks). */
  stunsDealt: number;
  stunsTaken: number;
  stunMsTaken: number;
  /** Vine damage over time dealt / taken (part of dmgDealt / dmgTaken). */
  vineDealt: number;
  vineTaken: number;
  /** HP my vines drained back to me. */
  healed: number;
  /** My seeds that reached their island unblocked (each grew one layer). */
  seedsPlanted: number;
  /** Vine layers my burns cleared (any owner's). */
  layersCleared: number;
  /** v2.37: vine roots and the time rooted, root to unroot, awake or not (ms; 0 in older matches). v2.39: standing still, not an ultimate. */
  roots: number;
  rootedMs: number;

  // renames
  /** The island I was typing got renamed → my next successful submit at that island. */
  renameReactMs: { median: number; samples: number } | null;
}

/** One line of data/logs/matches.jsonl. */
export interface MatchRecord {
  /** Bump when fields change. 2 (v2.12): `id`, `botProfile` derived from the players; 1: matches imported from the old JSONL log. */
  schema: 1 | 2;
  /** Match id (UUID; the DB primary key). */
  id: string;
  /** package.json version (or TW_VERSION), else 'dev'. */
  version: string;
  /** ISO time the match ended. */
  at: string;
  roomId: string;
  mode: GameMode;
  islands: number;
  /** Island names when play started (for replays). */
  islandNames: string[];
  durationMs: number;
  endReason: EndReason;
  /** Derived from the players (the one with result 'win'); not stored in the DB. */
  winner: string | null;
  humans: number;
  bots: number;
  /** Derived from the players: the first bot's profile, null without bots (not stored in the DB). */
  botProfile: RecordBotProfile | null;
  /** Every 5 s of play (and at the end): [ms since start, hp of each player in `players` order (null once gone)]. */
  hpTimeline: Array<[number, ...(number | null)[]]>;
  /** First projectile hit, ms after the start. */
  firstHitAt: number | null;
  players: PlayerRecord[];
  /** v2.23: `matches.word_list` (wordListId: 'std' | 'tier:2-5' | 'v7000:3-4' | 'custom'); missing on records from before v2.23. */
  wordList?: string;
}

// ---------- v2.19 private rooms (lobby side; the match itself uses the messages above) ----------

/** Five capitals from ROOM_CODE_ALPHABET. */
export type RoomCode = string;
export interface RoomSettings {
  mode: GameMode;
  /** Every bot of the room types at this speed (ROOM_BOT_WPM, step 5). */
  botWpm: number;
  /** Every bot of the room uses this weapon; 'random' = each bot draws one (shown on its member row). */
  botWeapon: WeaponId | 'random';
  /** v2.23: the word list (built-in std / tier range / 7000 range, or a custom list parsed with `parseWordList`). */
  words: WordListPick;
}
export interface RoomMember {
  id: string;
  nick: string;
  level: number;
  /** v2.34.7 §3: absent = another human's pick, revealed when the match starts (`start` carries everyone's). */
  weapon?: WeaponId;
  isBot: boolean;
  /** Bots: the room's bot speed. */
  wpm?: number;
  cosmetics: Cosmetics;
  host: boolean;
  /** docs/SPEC-room-ready.md: a non-host human pressed 準備 (absent for the host, bots and spectators: they need not). */
  ready?: boolean;
  /** docs/SPEC-room-spectate.md: a human in the spectator seats (absent: a battle seat). */
  spectator?: true;
}
export interface LobbyRoomState {
  code: RoomCode;
  /** A practice room (me + one bot, no code shown, nobody can join). */
  practice: boolean;
  /** The receiver's member id. */
  youId: string;
  status: 'waiting' | 'playing';
  settings: RoomSettings;
  /** Words the next match will use (the resolved list: a tier / level range is the union of its files). */
  wordCount: number;
  /** Humans in join order, then bots (docs/SPEC-room-spectate.md: spectators carry `spectator`). */
  members: RoomMember[];
  canStart: boolean;
  /** Why START is off (worked out by the server; v2.33: a code, the client words it). */
  startBlock?: StartBlock;
}

/** v2.33: why a private room cannot start yet (`LobbyRoomState.startBlock`); the client translates it. */
export type StartBlock =
  | { code: 'playing' }
  | { code: 'need'; n: number } // n more players needed
  | { code: 'duel_two' } // a duel is exactly 2 players (no longer sent: docs/SPEC-room-spectate.md keeps the battle seats within the mode)
  | { code: 'ffa_max'; max: number } // free-for-all: at most max players (no longer sent, as duel_two)
  | { code: 'words_min'; min: number; have: number }
  | { code: 'not_ready'; n: number } // docs/SPEC-room-ready.md: n non-host humans have not pressed 準備
  | { code: 'no_human' }; // docs/SPEC-room-spectate.md: no human in the battle seats (no all-bot match)

/** `roomBot`: add a bot, remove the bot `id`, or (v2.22) give the bot `id` its own weapon. */
export type RoomBotOp = { add: true } | { add: false; id: string } | { id: string; weapon: WeaponId };

// ---------- Client -> Server ----------

export type C2S =
  /**
   * `clientId` (v2.10): random 16-hex id kept in localStorage, links one browser's matches in the log.
   * `phone` (docs/SPEC-mobile-playable.md §1.8): this tab plays in phone mode — stored in `match_players.phone` for analysis
   * only, never sent to anyone; absent (older clients) = unknown, a non-boolean is ignored. createRoom / joinRoom carry it too.
   */
  | {
      t: 'join';
      nick: string;
      mode: GameMode;
      weapon: WeaponId;
      clientId?: string;
      phone?: boolean;
      /** v2.20: wait for a real opponent only — the queue never fills this ticket's room with bots. */
      humansOnly?: boolean;
      /** docs/SPEC-ranked-season.md §1: a ranked duel (absent / false: casual; ignored for FFA). */
      ranked?: boolean;
    }
  /** Leave the matchmaking queue. */
  | { t: 'cancel' }
  /** docs/SPEC-queue-weapon.md: while queued, play this weapon instead (the ticket keeps its place; a locked one is refused). */
  | { t: 'queueWeapon'; weapon: WeaponId }
  /** docs/SPEC-ranked-bo3.md §2: this game's weapon in a ranked series (one this player has not used in it; refused otherwise). */
  | { t: 'pickWeapon'; weapon: WeaponId }
  /** Sent once after `welcome`, when the scene and fonts are loaded. */
  | { t: 'ready' }
  /** Whole typing buffer after every change (idempotent). */
  | { t: 'input'; text: string; cts: number }
  /** Space/Enter: validate `text` against island names. */
  | { t: 'submit'; text: string; cts: number }
  | { t: 'leave' }
  /**
   * v2.39.2 §4.4: sent on reconnect while the client is still in a match — give me my seat back, even if the connection
   * that held it has not been seen to die yet (a half-open socket, up to the heartbeat); `error no_seat` if there is none.
   */
  | { t: 'resume' }
  /** `rtt` (v2.10): the client's last measured round trip in ms (match log). */
  | { t: 'ping'; n: number; rtt?: number }
  /**
   * v2.19 private rooms. Identity as for `join` (session cookie; guests too). `settings.words`
   * (v2.23) is a WordListPick; a custom list is parsed again by the server (`parseWordList`).
   * `leave` only leaves the match; `leaveRoom` (or closing the socket) leaves the room.
   */
  | { t: 'createRoom'; nick: string; weapon: WeaponId; clientId?: string; phone?: boolean; settings?: Partial<RoomSettings>; practice?: boolean }
  | { t: 'joinRoom'; code: string; nick: string; weapon: WeaponId; clientId?: string; phone?: boolean }
  | { t: 'leaveRoom' }
  /** Host only. */
  | { t: 'roomSettings'; settings: Partial<RoomSettings> }
  /** Host only. */
  | ({ t: 'roomBot' } & RoomBotOp)
  /** My own weapon for the next match. */
  | { t: 'roomWeapon'; weapon: WeaponId }
  /** docs/SPEC-room-ready.md: a non-host member is ready for the next match (or no longer). */
  | { t: 'roomReady'; ready: boolean }
  /** docs/SPEC-room-spectate.md: take a battle seat (true) or move to the spectator seats (false); while waiting only. */
  | { t: 'roomSeat'; seat: boolean }
  /** Host only (docs/SPEC-room-spectate.md): send member `id` out of the room while waiting (they may come back). */
  | { t: 'roomKick'; id: string }
  /** docs/SPEC-room-spectate.md §1.7: back from /wizard — the server reads my equipped cosmetics again (no content sent). */
  | { t: 'roomCosmetics' }
  /** Host only. */
  | { t: 'startRoom' }
  | SandboxC2S
  /** docs/SPEC-pve-m1-slice.md §3.3: the dungeon (dev only; a server without DUNGEON=1 answers `error dungeon_off`). */
  | DungeonC2S;

/**
 * docs/SPEC-demo-sandbox.md: /demo's sandbox room (one per connection, me + one bot, nothing recorded). Dev only: a server
 * without SANDBOX=1 answers every one with `error sandbox_off`. `start` (re)opens it (`countdown`: the real countdown, else
 * straight into play; `cosmetics`: worn by both seats, not checked); `bot` makes the bot submit the word a player would
 * type (`ult` / `selfUlt` fill its rage first; `caps`: rage full and my island's name typed in capitals but not sent — again: the input is emptied); `end` is the real end with `winner` first.
 */
export type SandboxC2S =
  /** docs/SPEC-wind-staff.md §4: `watch` (10–150): both wizards are bots of that WPM (my seat too) — two bots to watch. */
  | { t: 'sandbox'; op: 'start'; me: WeaponId; bot: WeaponId; countdown?: boolean; cosmetics?: Cosmetics; watch?: number }
  | { t: 'sandbox'; op: 'pause' }
  | { t: 'sandbox'; op: 'resume' }
  | { t: 'sandbox'; op: 'set'; who: 'me' | 'bot'; hp?: number; rage?: number; weapon?: WeaponId; frostStacks?: number; shieldCdMs?: number }
  | { t: 'sandbox'; op: 'bot'; act: SandboxBotAct }
  | { t: 'sandbox'; op: 'auto'; on: boolean }
  | { t: 'sandbox'; op: 'god'; on: boolean }
  | { t: 'sandbox'; op: 'rename'; islandId: number }
  | { t: 'sandbox'; op: 'end'; winner: 'me' | 'bot' };
export type SandboxBotAct = 'shot' | 'ult' | 'selfUlt' | 'shield' | 'teleport' | 'caps';

// ---------- Server -> Client ----------

/** v2.15: machine-readable S2C `error` codes. */
export type ErrorCode =
  | 'handle_required'
  | 'weapon_locked'
  // docs/SPEC-ranked-season.md §2: a ranked join without RANKED_MIN_WEAPONS weapons (or no season yet) — nothing is queued
  | 'ranked_locked'
  // v2.34.8: this account joined a match from another connection; this one was taken out (docs/SPEC-pve-entrance.md §1.8:
  // also its live dungeon run, taken back by another connection)
  | 'joined_elsewhere'
  // v2.39.2: `resume` found no seat of mine (the match is over or was never mine) — back to the lobby (docs/SPEC-pve-entrance.md:
  // nor a live dungeon run of my account; `dungeon abandon` from a connection that holds no player run)
  | 'no_seat'
  // SPEC-match-lifecycle §3: the server is restarting — no new matches or rooms (draining); a live match ran out of
  // the drain's time and was dropped unrecorded (match_aborted)
  | 'draining'
  | 'match_aborted'
  // v2.19 private rooms (v2.33: the client words every code; the server sends no text)
  | 'room_not_found'
  | 'room_full'
  | 'room_playing_full' // no longer sent (docs/SPEC-room-spectate.md: a full battle seat makes a spectator)
  | 'room_kicked' // docs/SPEC-room-spectate.md: the host sent me out of the room
  | 'room_not_host'
  | 'room_words'
  | 'room_cant_start'
  | 'room_rate_limited'
  // docs/SPEC-demo-sandbox.md: a `sandbox` message to a server without SANDBOX=1
  | 'sandbox_off'
  // docs/SPEC-pve-m1-slice.md §2.1: a `dungeon` message to a server without DUNGEON=1 (docs/SPEC-pve-entrance.md: an
  // `enter` / `abandon` to a server without an account database — docs/SPEC-pve-launch.md §1)
  | 'dungeon_off'
  // docs/SPEC-pve-entrance.md §1.2, §1.8: an `enter` refused — a connection without a session; a stage that is not open to
  // it (unknown, no data, or the node before not cleared). (docs/SPEC-no-newcomer-gates.md §1.4: no newcomer refusal.)
  // (A weapon it does not own: `weapon_locked` with `weapon`; draining: `draining`; a full account without a handle:
  // `handle_required`.)
  | 'dungeon_no_session'
  | 'dungeon_locked'
  // docs/SPEC-pve-launch.md §1: this account started too many runs in the last minute (`enter`)
  | 'dungeon_rate_limited'
  // docs/SPEC-server-guard.md §1.2: /ws is at its global / per-IP connection cap — sent once, then closed with 1013
  | 'server_full'
  | 'network_full';

export type S2C =
  /** docs/SPEC-mail-ops.md §1.8: this account's mail changed (a GM reply or GM-started mail, a broadcast started or recalled) — re-read /api/me. */
  | { t: 'mail' }
  /**
   * Sent on join, whenever the queue changes and when this ticket's level gap
   * relaxes (v2.17.1). `count`: players this ticket could be grouped with right
   * now, itself included; `queuedAt`: this ticket's join time (server time).
   */
  | { t: 'queued'; mode: GameMode; count: number; needed: number; queuedAt: number }
  /** docs/SPEC-room-spectate.md: `spectator` = watching a private match; `selfId` is then the player whose view I get. */
  | { t: 'welcome'; selfId: string; state: RoomState; spectator?: true }
  | { t: 'snapshot'; state: RoomState }
  /** hp / rage of every player, every TICK_SYNC_INTERVAL_MS. */
  | { t: 'tick'; players: TickPlayer[] }
  /** Also sent (phase 'countdown') when the countdown actually starts. */
  | { t: 'phase'; phase: Phase; phaseEndsAt: number; countdownStartedAt: number }
  | { t: 'playerJoined'; player: PlayerState }
  | { t: 'playerLeft'; pid: string }
  /** v2.39.2: `pid`'s socket closed (true) / they reconnected to their seat (false). */
  | { t: 'offline'; pid: string; offline: boolean }
  | { t: 'typing'; pid: string; text: string }
  /** `stunnedUntil`: the player's current stun end, unchanged by the miss (a miss never stuns). */
  | { t: 'miss'; pid: string; stunnedUntil: number }
  /**
   * Only sent to the player concerned; the buffer is kept and nothing else happens
   * (except `rageNotFull`, which comes with a `miss`: buffer cleared, no stun).
   */
  /** `target` (v2.34.5, `tutorialTarget` only): the name the tutorial wants typed. */
  | { t: 'feedback'; pid: string; kind: FeedbackKind; target?: string }
  | { t: 'shot'; shot: Shot; rage: number }
  | {
      t: 'shotResult';
      shotId: number;
      pid: string;
      to: number;
      result: ShotResult;
      dmg: number;
      victimId?: string;
      victimHp?: number;
      /** Shatter damage on top of `dmg` (the projectile's own damage): v2.20 only the thaw shatter (v2.13–v2.19 also the third stack). */
      shatter?: number;
      /**
       * v2.14: a normal frost bolt shattered the ice — the victim is thawed (`victimFrozenUntil` = now).
       * v2.20: any projectile does it; a frost ultimate then re-freezes (`victimFrozenUntil` = the new end).
       */
      thawed?: true;
      /** v2.20: who the thaw shatter (`shatter`) is credited to — whoever froze the victim. */
      thawBy?: string;
      /** Frost ultimate hit, third frost stack or thaw: the victim's new frozenUntil. */
      victimFrozenUntil?: number;
      /** Frost hit (normal or ultimate): the victim's frost stacks / decay timer after it. */
      victimFrostStacks?: number;
      victimFrostDecayAt?: number;
      /** blocked: the defender's shield broke; shieldUntil is now the invulnerability end. */
      shieldBroken?: boolean;
      victimShieldUntil?: number;
      /** blocked ultimate: the defender's rage after the block bonus. */
      victimRage?: number;
    }
  | {
      t: 'action';
      pid: string;
      kind: ActionKind;
      weapon: WeaponId;
      from: number;
      to: number;
      word: string;
      /** teleportBegin: landing time (v2.13: TELEPORT_DELAY_MS + 300 ms per frost stack after now). teleport: landing time. teleportCancel: when it was cancelled. */
      at?: number;
      /** teleportBegin (v2.13): when the channel started (the channel bar's denominator is at − startedAt). */
      startedAt?: number;
      /** shield: shieldUntil / shieldCdUntil. */
      until?: number;
      cdUntil?: number;
    }
  /**
   * Islands start burning at `from` (the fire-ultimate ring reaches them; a normal
   * fire hit has from = landing time) until `until`. `originIslandId`: where it landed.
   */
  | { t: 'scorch'; items: ScorchItem[]; pid: string; originIslandId: number }
  /** An island's name was used (shot fired / teleport started / shield up, v2.8) and it got a new name (v2.7). */
  | { t: 'rename'; islandId: number; name: string; nextName: string; graceNames: GraceName[]; at: number }
  | { t: 'freeze'; pids: string[]; until: number; byPid: string }
  /** v2.31: a thunder ultimate stunned `pid` until `until` (not the self-inflicted `miss` stun). */
  | { t: 'stun'; pid: string; until: number; byPid: string }
  /** docs/SPEC-wind-staff.md: the wind staff's ultimate pinned `pid` (no teleport) until `until`. */
  | { t: 'pin'; pid: string; until: number; byPid: string }
  /** v2.37: `pid` (vine staff) rooted; their vines wake at `awakeAt` (server time). */
  | { t: 'root'; pid: string; awakeAt: number }
  /** v2.37: `pid`'s root ended (teleport, shield, freeze, stun or death): their vines sleep again. */
  | { t: 'unroot'; pid: string }
  /** v2.31: an island's vines changed (a seed grew a layer, or a burn cleared them): its whole new state. */
  | { t: 'vine'; island: number; vines: VineStack[] }
  /** Frost stacks changed by decay, a teleport take-off, a freeze or death (hits use shotResult). */
  | { t: 'frost'; pid: string; stacks: number; decayAt: number }
  | { t: 'death'; pid: string; killerId: string | null; cause: DeathCause; respawnAt: number }
  | { t: 'respawn'; pid: string; islandId: number; at: number; shieldUntil: number }
  /**
   * `record` (v2.10): the match-log line for this match (`clientId` / `userAgent`
   * are blanked in the copy sent to clients). `award` (v2.16): XP / level / new
   * records of every human with an account (missing when nothing was written:
   * MATCH_DB=0 or a failed write). v2.34.5: `record` is optional — the server always sends it; the client's
   * /tutorial ends its fake match without one.
   */
  | { t: 'end'; ranking: RankEntry[]; record?: MatchRecord; award?: MatchAward; /** docs/SPEC-ranked-bo3.md: a series game's place in it (`over`: the award is the whole series'). */ series?: SeriesView }
  /** docs/SPEC-ranked-bo3.md §2, §3: the series between games — its score, the weapons used, this game's pick and its clock. */
  | { t: 'series'; state: SeriesView; /** a series given up between games: the whole series' award (this player's, if any) */ award?: PlayerAward }
  /**
   * Generic error. v2.15: `code` 'handle_required' = this account must pick a handle
   * before it can join (the client shows the handle card). v2.18: 'weapon_locked' =
   * this account has not unlocked `weapon` (the join is refused, nothing is queued).
   * `message`: retired — v2.33 on the server no longer fills it; the client translates `code`.
   */
  | { t: 'error'; code?: ErrorCode; message?: string; weapon?: WeaponId }
  /**
   * v2.19: the whole private room as the receiver sees it — on entering, whenever anyone comes
   * or goes, settings / weapons / bots change, the host changes, or a match ends (back to waiting).
   */
  | { t: 'roomState'; room: LobbyRoomState }
  /**
   * docs/SPEC-demo-sandbox.md §1.4: the sandbox's state after each start / pause / resume / auto / god. Its clock is
   * `frozenAt ?? serverNow − pausedTotal`; the client sets its own game clock to the same.
   */
  | { t: 'sandbox'; paused: boolean; pausedTotal: number; frozenAt: number | null; auto: boolean; god: boolean }
  | { t: 'pong'; n: number; st: number }
  /** docs/SPEC-pve-m1-slice.md §3.3: the dungeon's messages (`dg…`). */
  | DungeonS2C;

export function encode(msg: C2S | S2C): string {
  return JSON.stringify(msg);
}

export function decode<T>(raw: string): T | null {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && typeof v.t === 'string' ? (v as T) : null;
  } catch {
    return null;
  }
}

/** docs/SPEC-ranked-bo3.md: a ranked series as one player sees it (`players[0]` is that player). */
export interface SeriesView {
  /** The game being picked or played, 1..BO3_GAMES (a replayed draw keeps its number). */
  game: number;
  /** `gap`: the last game's result shows until the next pick. */
  phase: 'pick' | 'game' | 'gap' | 'over';
  /** `pick`: when it ends; `gap`: when the next pick starts (server time, ms); else null. */
  until: number | null;
  /** The server's clock when this was sent (the client turns pickUntil into its own time). */
  serverNow: number;
  players: {
    nick: string;
    wins: number;
    /** This series' games so far, in order: the weapon played (the game being played included once it started). */
    used: WeaponId[];
    /** `pick`: has picked this game's weapon (only the player's own pick is shown, in `mine`). */
    picked: boolean;
    /** docs/SPEC-ranked-arena.md §2: how the room draws them — outfit (absent: the default look), level, the trophies shown (null: none). */
    cosmetics?: Cosmetics;
    level: number;
    trophies: number | null;
  }[];
  /** This player's weapons still allowed and its current pick (null: none yet). */
  choices: WeaponId[];
  mine: WeaponId | null;
  /** `over`: the winner's index in `players` (null: nobody won, e.g. both offline). */
  winner: number | null;
  /** Each finished game's winner (an index in `players`; null: nobody won it). A replayed draw is not a game. */
  results: (number | null)[];
  /** `gap`: the last game was a draw — it is played again (same weapons, same number). */
  replay: boolean;
}

