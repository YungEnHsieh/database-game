export const WORLD_W = 1600;
export const WORLD_H = 900;

export const TICK_RATE = 20;
export const TICK_MS = 1000 / TICK_RATE;
export const SNAPSHOT_INTERVAL_MS = 1000;

/**
 * HP cap at level 1 (v2.16: the cap is `hpMaxFor(level)`; sims use this). scale-x10: 150 → 1500 — every HP and damage
 * number ×10 (docs/SPEC-scale-x10.md); events of schema < 8 are at the old scale (metrics.ts converts them).
 */
export const PLAYER_MAX_HP = 1500;
/** scale-x10: level-1 attack, the divisor of `scaledDamage` (damage = power × attack ÷ ATTACK_BASE). */
export const ATTACK_BASE = 100;

export const RESPAWN_MS = 3000;
/** Shield granted on (re)spawn in FFA. */
export const SPAWN_SHIELD_MS = 1500;
export const KILL_SCORE = 500; // scale-x10: 50 → 500 (score = damage + kills, same weight)
/** How long the results screen stays up before the room closes. */
export const RESULTS_MS = 8_000;
/**
 * A new room waits for every human's `ready` (scene + fonts loaded) before the
 * countdown starts, but never longer than this.
 */
export const READY_TIMEOUT_MS = 5750; // v2.35.1: 4 s → 5.75 s, kept 1 s past MATCH_INTRO_MS (as before: 3 s / 4 s)
/**
 * v2.29 §1.2: the match intro (配對成功畫面) stays up at least this long — the countdown starts
 * at the later of "everyone ready" and room creation + MATCH_INTRO_MS (or READY_TIMEOUT_MS).
 * Must be ≤ READY_TIMEOUT_MS (asserted in server/test/match/ready.test.ts).
 * v2.35.1: 3 s → 4.75 s — the lobby's crossing (its circle opening, 2.25 s, then the clouds rolling in, 0.5 s) brings the
 * match page up at about 2.75 s; the intro is then read for 2 s over the clouds before the countdown starts; it stays up
 * through the countdown (docked at the top) until the 1, so the two overlap. (1 s was tried: the countdown ran while the
 * lobby still played and the 3 was lost.)
 */
export const MATCH_INTRO_MS = 4_750;
/** The last part of the countdown shows GO; input still unlocks only when playing starts. */
export const COUNTDOWN_GO_MS = 800;

// ---------- shield ----------
/** Longest a shield stays up; it breaks on the first projectile it blocks (v2.6). v2.35.0: 3 s (was 1.5 s; docs/SPEC-v2.35.0.md). */
export const SHIELD_MS = 3000;
/** Cooldown counted from the moment the shield goes up. */
export const SHIELD_CD_MS = 4000;
/** After the shield breaks, anything landing within this window is still blocked. */
export const SHIELD_BREAK_INVULN_MS = 500;
/** Rage gained by the defender for blocking an ultimate (SPEC-rage-skill: 19, was 20). */
export const RAGE_ULT_BLOCKED = 19;
/** SPEC-rage-skill: rage gained by the defender for blocking a normal bolt. */
export const RAGE_BLOCKED = 8;

// ---------- frost stacks (v2.6) ----------
/** Normal frost hits add one stack; at this many the victim freezes and the stacks reset. */
export const FROST_STACKS_TO_FREEZE = 3;
export const FROST_STACK_FREEZE_MS = 2000;
/**
 * v2.13: extra damage on the hit that reaches FROST_STACKS_TO_FREEZE (part of that hit's dmg).
 * v2.20: 0 — the third stack only freezes (kept so old notes / tools still resolve the name).
 */
export const FROST_SHATTER_DMG = 0;
/**
 * Shatter the ice (v2.14; v2.20: any projectile, ultimates included): hitting a frozen
 * victim thaws them at once and deals this much on top (part of that hit's dmg, capped by
 * the HP left), credited to whoever froze them; no frost stack is added.
 */
export const FROST_THAW_SHATTER_DMG = 80; // scale-x10: a power (8 → 80)
/** Single decay timer: one stack fades this long after the last stack change. */
export const FROST_STACK_DECAY_MS = 8000;

// ---------- teleport ----------
/** Channel time before a teleport lands; the player can still be hit meanwhile. */
export const TELEPORT_DELAY_MS = 300;
/** v2.13: the channel grows by this per frost stack carried when the teleport is submitted. */
export const TELEPORT_CHANNEL_PER_STACK_MS = 300;
/**
 * Intent lock: submitting an island an enemy left less than this long ago
 * still counts as an attack (the shot misses) instead of a teleport.
 */
export const INTENT_LOCK_MS = 1500;

// ---------- rage ----------
export const RAGE_MAX = 100;
/**
 * Rage for landing a normal bolt (vine seeds included; an ultimate hit or an ultimate's extra seed gives nothing).
 * SPEC-rage-skill: 17 (was 20) — six hits fill it. Being hit, seeds landing and vine bites give nothing; rage does not decay.
 */
export const RAGE_HIT_DEALT = 17;
/** SPEC-rage-skill §1.2: the player a bolt was aimed at teleported after it was fired and it missed them. */
export const RAGE_DODGE = 11;
/** SPEC-rage-skill: rage lost per submit that is no island name (subtracted; never below 0, ignored at full rage). */
export const RAGE_MISS = 6;

// ---------- scorch ----------
/** A power per second (scale-x10: 6 → 60). */
export const SCORCH_DPS = 60;
/**
 * Fire ultimate scorch spreads as a ring from the landing island (world units
 * per second): each island starts burning when the ring reaches it (v2.7).
 */
export const SCORCH_WAVE_SPEED = 1600;

// ---------- vines (v2.31) ----------
/**
 * Vine damage per second per enemy layer on the island a player stands on — only while the vine's owner is rooted and
 * awake (v2.37). v2.36.0 had 0.5 for the always-on vines; v2.37 back to 1; v2.39 0.8 (docs/SPEC-v2.39.md §3); scale-x10: 8, a power;
 * docs/SPEC-vine-buff.md: 6 (most of the damage moved to the seeds).
 */
export const VINE_DPS_PER_LAYER = 6;
/**
 * v2.39 (was v2.37's VINE_ROOT_MS): a vine player's vines wake once they have stood this long on one island (from a landing,
 * or from the end of a shield / freeze / stun; v2.39.2: 1.5 s, was 1 s); a teleport, shield, freeze, stun or death puts them back to sleep.
 */
export const VINE_WAKE_MS = 1500;
/** Share of vine damage drained back to the vine's owner (fractions carry over between ticks). */
export const VINE_LIFESTEAL = 0.5;
/** A burning window clears every vine on its island once it has burnt this long. */
export const VINE_BURN_CLEAR_MS = 1000;

// ---------- island renames (v2.7) ----------
/** After an island is renamed its previous name is still accepted for this long (v2.11: 0.5 s; every old name keeps its own window). */
export const NAME_GRACE_MS = 500;

/** Lightweight hp/rage sync interval (`tick` message). */
export const TICK_SYNC_INTERVAL_MS = 250;

/** Projectile flight = (SHOT_BASE_MS + distance / SHOT_SPEED) / weapon speedMul. */
export const SHOT_BASE_MS = 500;
export const SHOT_SPEED = 1.2;

export const ISLAND_RADIUS = 70;
/** v2.23: island names of every list (built-in and custom) are 2–14 letters a–z; docs/SPEC-first-match-teaches.md §1.3: 1–14. */
export const NAME_MIN_LEN = 1;
export const NAME_MAX_LEN = 14;
/** Typing buffer cap (the longest name + 3 so typos can be fixed). */
export const INPUT_MAX_LEN = 17;
/** v2.23 built-in word lists: data/words/tier1..WORD_TIERS.txt and v7000-L1..V7000_LEVELS.txt. */
export const WORD_TIERS = 8;
/**
 * docs/SPEC-first-match-teaches.md §1.3: the lowest built-in tier — Tier 0 (data/words/tier0.txt, the 26 letters a–z), which
 * private rooms may pick; public and ranked duels never draw under tier 2 (rankedTierRange).
 */
export const WORD_TIER_MIN = 0;
/**
 * v2.23 §1.2 / v2.29: each tier's letter-count window [min, max] (index = tier − 1).
 * scripts/words-build.mjs keeps its own TIERS table (a .mjs cannot import TS): keep both equal.
 */
export const WORD_TIER_LENGTHS: readonly (readonly [number, number])[] = [
  [2, 4],
  [3, 5],
  [4, 6],
  [4, 7],
  [5, 8],
  [6, 9],
  [7, 11],
  [8, 14],
];
/** docs/SPEC-first-match-teaches.md §1.3: Tier 0's letter count (one letter). */
export const WORD_TIER0_LENGTH: readonly [number, number] = [1, 1];
/** A tier's letter-count window [min, max] (Tier 0 included; undefined outside WORD_TIER_MIN..WORD_TIERS). */
export function tierLengths(tier: number): readonly [number, number] | undefined {
  return tier === 0 ? WORD_TIER0_LENGTH : WORD_TIER_LENGTHS[tier - 1];
}
export const V7000_LEVELS = 6;

export const NICK_MAX_LEN = 12;

/** v2.28 matchmaking: a ticket is first grouped only with players within this much hidden rating of it (v2.16–v2.27: ±5 levels)… */
export const MATCH_RATING_GAP = 150;
/**
 * docs/SPEC-match-limits.md §4: once relaxed, a public duel still never groups players further apart than this in hidden rating (both
 * waiting for humans only excepted); they get fill bots instead. FFA has no cap.
 */
export const MATCH_RATING_GAP_MAX = 300;
/**
 * …until that ticket has waited this long (v2.17.1: 5 s; v2.24: 4 s; then any rating).
 * Must stay below every mode's botFillAfterMs so a waiting human is always
 * matched with another human before bots are added (asserted in server/test/data/progression.test.ts).
 */
export const MATCH_LEVEL_RELAX_MS = 4_000;

/**
 * docs/SPEC-newcomer-path.md §1.5: an account (guests too) with fewer rated public duels than this (`users.rated_games`)
 * gets its public duel bot-filled the moment it joins — no queued humans, no botFillAfterMs wait (humansOnly excepted).
 */
export const NEWCOMER_MATCHES = 4; // docs/SPEC-tutorial-headline.md §17 (was 3)

/**
 * docs/SPEC-game-guide.md §1.3–§1.4 (docs/SPEC-first-match-teaches.md §1.5): the guide bot of game-guide matches 1 and 2 (an
 * account's public casual duels before its third finished match; the match log's bot_profile 'guide'). Every number of it is
 * here, one value per match — `[match 1, match 2]` (`guideBotNumbers`); the bot is server/src/GuideBot.ts. Match 3 has the real
 * fill bot (GUIDE3_ATTACK_SCALE).
 */
/** Its attack (Lv1 is ATTACK_BASE 100): a fire bolt 110 → 33 / 40, the scorch 60 a second → 18 / 22. */
export const GUIDE_BOT_ATTACK: readonly [number, number] = [30, 36];
/** Its bolts always fly this long, whatever the distance. */
export const GUIDE_FLIGHT_MS: readonly [number, number] = [3000, 2200];
/** The time between two of its keys. */
export const GUIDE_KEY_MS: readonly [number, number] = [400, 400];
/** A whole island name typed: it waits this long before sending (at once when the player leaves). */
export const GUIDE_HOLD_MS: readonly [number, number] = [1500, 800];
/** From a bolt landing to its next word's first key: uniform in [min, max]. */
export const GUIDE_GAP_MS: readonly [readonly [number, number], readonly [number, number]] = [
  [5000, 7000],
  [5000, 7000],
];
/** Its first word starts at the player's first hit on it, or this long after play starts, whichever comes first. */
export const GUIDE_FIRST_SHOT_MS: readonly [number, number] = [8000, 6000];
/** It changes islands every this many bolts (drawn again each time, uniform). */
export const GUIDE_MOVE_EVERY: readonly [readonly [number, number], readonly [number, number]] = [
  [2, 3],
  [2, 3],
];
/** docs/SPEC-game-guide.md §1.4: the chance it tries to teleport away from a plain bolt of the player's aimed at it. */
export const GUIDE_DODGE_CHANCE: readonly [number, number] = [0, 0.5];
/**
 * docs/SPEC-game-guide.md §1.4 (owner 2026-12-08): the time between two of its keys — and before the send — while it types a
 * dodge (moves and shots keep GUIDE_KEY_MS); match 1 never dodges (null).
 */
export const GUIDE_DODGE_KEY_MS: readonly [null, number] = [null, 150];
/** The match log's bot_profile for it (not a BotProfileId: it has no profile). */
export const GUIDE_PROFILE = 'guide';

/** The guide bot's numbers for game-guide match `n` (1 or 2), from the GUIDE_* tables above. */
export interface GuideBotNumbers {
  attack: number;
  flightMs: number;
  keyMs: number;
  holdMs: number;
  gapMs: readonly [number, number];
  firstShotMs: number;
  moveEvery: readonly [number, number];
  dodgeChance: number;
  /** GUIDE_DODGE_KEY_MS (match 1, which never dodges: its keyMs). */
  dodgeKeyMs: number;
}
export function guideBotNumbers(n: 1 | 2): GuideBotNumbers {
  const i = n - 1;
  return {
    attack: GUIDE_BOT_ATTACK[i]!,
    flightMs: GUIDE_FLIGHT_MS[i]!,
    keyMs: GUIDE_KEY_MS[i]!,
    holdMs: GUIDE_HOLD_MS[i]!,
    gapMs: GUIDE_GAP_MS[i]!,
    firstShotMs: GUIDE_FIRST_SHOT_MS[i]!,
    moveEvery: GUIDE_MOVE_EVERY[i]!,
    dodgeChance: GUIDE_DODGE_CHANCE[i]!,
    dodgeKeyMs: GUIDE_DODGE_KEY_MS[i] ?? GUIDE_KEY_MS[i]!,
  };
}

/**
 * docs/SPEC-game-guide.md §1.5: game-guide match 3's bot is the real fill bot (`human4`, never the dodger), its attack this share
 * of its level's (`round(attackFor(level) × GUIDE3_ATTACK_SCALE)`); its words Tier 1 ('guide3').
 */
export const GUIDE3_ATTACK_SCALE = 0.75;
/** docs/SPEC-game-guide.md §1.2: an account's first this many finished matches' public casual duels are the game guide. */
export const GUIDE_MATCHES = 3;

/** docs/SPEC-game-guide.md §1.1: which game-guide match a room is (1–3; 0 in `meta.guide`: none). */
export type GuideMatch = 1 | 2 | 3;
/**
 * docs/SPEC-game-guide.md §1.1, §1.7: the match log's word_list of game-guide match `n` ('guide1': Tier 0 + data/words/first2.txt;
 * not a WordListPick).
 */
export const guideWordList = (n: GuideMatch): string => `guide${n}`;

/** docs/SPEC-ranked-bo3.md: a ranked duel is a series, won by the first to BO3_WINS games (at most BO3_GAMES). */
export const BO3_WINS = 2;
export const BO3_GAMES = 3;
/** §2: how long each game's weapon pick lasts (both picked: it starts at once). */
export const BO3_PICK_MS = 15_000;
/** §3: a game's result shows this long before the next pick. */
export const BO3_GAP_MS = 4_000;
/** §5: a 2 : 0 series moves the trophies × this (owner 2026-11-26: 1.18). */
export const BO3_SWEEP = 1.18;
/** §5: a 2 : 0 series' winner gets this share of its two games' XP and coins on top (owner 2026-11-26: 0.18). */
export const BO3_SWEEP_BONUS = 0.18;

export type GameMode = 'duel' | 'ffa';

export interface ModeConfig {
  maxPlayers: number;
  /** Players needed before a room is created (bots fill the rest). */
  minPlayers: number;
  islands: number;
  durationMs: number;
  /** Counted from the moment everyone is ready (or READY_TIMEOUT_MS passed); ends with COUNTDOWN_GO_MS of GO. */
  countdownMs: number;
  /** How long a ticket waits (from its own join) before bots fill the gap (v2.24: 7 s, after MATCH_LEVEL_RELAX_MS). */
  botFillAfterMs: number;
  respawn: boolean;
  /** Late joiners may enter a room during its countdown (FFA only). */
  lateJoin: boolean;
}

export const MODES: Record<GameMode, ModeConfig> = {
  duel: {
    maxPlayers: 2,
    minPlayers: 2,
    islands: 6,
    durationMs: 3 * 60_000,
    countdownMs: 3_800,
    botFillAfterMs: 7_000,
    respawn: false,
    lateJoin: false,
  },
  ffa: {
    maxPlayers: 8,
    minPlayers: 3,
    islands: 12,
    durationMs: 3 * 60_000,
    countdownMs: 5_800,
    botFillAfterMs: 7_000,
    respawn: true,
    lateJoin: true,
  },
};

// ---------- v2.19 private rooms, custom word lists, practice ----------
/** Room codes: five capitals from an alphabet without I L O Q (easy to read aloud and type). */
export const ROOM_CODE_LEN = 5;
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPRSTUVWXYZ';
/** Custom word lists: at most this many words (letters only, NAME_MIN_LEN–NAME_MAX_LEN). */
export const ROOM_WORDS_MAX = 500;
/** The raw text of a custom list is cut to this many characters before it is parsed. */
export const ROOM_WORDS_TEXT_MAX = 8192;
/** Bot speed of a room: [min, max], step ROOM_BOT_WPM_STEP, default ROOM_BOT_WPM_DEFAULT. */
export const ROOM_BOT_WPM = [20, 100] as const;
export const ROOM_BOT_WPM_STEP = 5;
export const ROOM_BOT_WPM_DEFAULT = 45;
/** Weapon of a room's bots: one of WEAPON_IDS, or 'random' (each bot draws its own). */
export const ROOM_BOT_WEAPON_DEFAULT = 'random' as const;
/** docs/SPEC-room-spectate.md: at most this many humans in a private room (battle seats + spectators). */
export const ROOM_MEMBERS_MAX = 8;
/** A room nobody is in is deleted after this long… */
export const ROOM_EMPTY_MS = 60_000;
/** …and any room after this long without an action (a running match keeps it alive). */
export const ROOM_IDLE_MS = 2 * 60 * 60_000;

/**
 * Fewest words a custom list needs in `mode`: three per island + 4 (duel 22, FFA 40) — the
 * names in use are at most the islands × 2 (current + next, v2.24) plus the names in rename
 * grace, so leave room.
 */
export function ROOM_WORDS_MIN(mode: GameMode): number {
  return 3 * MODES[mode].islands + 4;
}

/** A bot speed from anything: clamped to ROOM_BOT_WPM and rounded to the step (not a number → the default). */
export function clampBotWpm(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return ROOM_BOT_WPM_DEFAULT;
  const stepped = Math.round(n / ROOM_BOT_WPM_STEP) * ROOM_BOT_WPM_STEP;
  return Math.min(ROOM_BOT_WPM[1], Math.max(ROOM_BOT_WPM[0], stepped));
}

/** A room code as typed (any case, spaces around) → the canonical code, or null when it cannot be one. */
export function normalizeRoomCode(raw: unknown): string | null {
  const s = String(raw ?? '').trim().toUpperCase();
  if (s.length !== ROOM_CODE_LEN) return null;
  for (const c of s) if (!ROOM_CODE_ALPHABET.includes(c)) return null;
  return s;
}

// ---------- docs/SPEC-word-lists.md: custom word lists kept on a full account ----------
/** Most saved word lists per account (importing a share code counts too). */
export const WORD_LISTS_MAX = 10;
/** Longest list name (characters, after control characters are removed and the ends trimmed). */
export const WORD_LIST_NAME_MAX = 40;
/** A share code: this many letters of ROOM_CODE_ALPHABET. */
export const WORD_LIST_CODE_LEN = 8;

// ---------- v2.30 mailbox ----------
/** Longest mail message (characters, after trim). */
export const MAIL_TEXT_MAX = 2000;
/** v2.30.1: most coins one GM reply or system mail may carry. */
export const MAIL_COINS_MAX = 500;
/** v2.30.1: a system mail is listed (and claimable) this many days by default; 1–365. */
export const MAIL_BROADCAST_DAYS = 30;
export const MAIL_BROADCAST_DAYS_MAX = 365;
