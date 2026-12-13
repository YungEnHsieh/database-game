import { GUEST_HANDLE_HEX, GUEST_HANDLE_PREFIX, HANDLE_MAX, validateHandle } from '@typewizard/shared';

/** v2.24: plain first names, no "Bot " prefix (the fill bot is not announced as a bot). docs/SPEC-bot-looks.md §2: one style of several. */
const FIRST_NAMES = [
  'Ava', 'Kai', 'Mia', 'Leo', 'Zoe', 'Max', 'Ivy', 'Rex', 'Uma', 'Jax',
  'Ben', 'Eli', 'Amy', 'Sam', 'Lily', 'Noah', 'Emma', 'Jack', 'Ruby', 'Owen',
  'Nina', 'Luke', 'Ella', 'Finn', 'Rosa', 'Theo', 'Lena', 'Adam', 'Iris', 'Cole',
];

/** docs/SPEC-bot-looks.md §2: short words players name themselves after (lower case; capitalised or joined as a style asks). */
const WORDS = [
  'mochi', 'kuro', 'shiro', 'tofu', 'boba', 'miso', 'yuzu', 'momo', 'nori', 'taro', 'sora', 'haru', 'yuki', 'rin', 'kiki',
  'nova', 'luna', 'sol', 'astro', 'comet', 'orbit', 'pixel', 'byte', 'neon', 'echo', 'nyx', 'zen', 'flux', 'volt', 'apex',
  'lynx', 'fox', 'wolf', 'owl', 'crow', 'raven', 'panda', 'otter', 'koala', 'tiger', 'mango', 'peach', 'kiwi', 'lemon', 'olive',
  'maple', 'cedar', 'fern', 'moss', 'river', 'storm', 'frost', 'ember', 'ash', 'blaze', 'spark', 'drift', 'cloud', 'rain', 'mist',
  'sage', 'rune', 'wisp', 'hex', 'glyph', 'arcane', 'mystic', 'magic', 'spell', 'charm', 'potion', 'quill', 'scroll', 'tome', 'staff',
  'typer', 'keys', 'swift', 'quick', 'rapid', 'clack', 'tap', 'click', 'combo', 'crit', 'dodge', 'blink', 'zap', 'boom', 'pew',
  'tea', 'cocoa', 'latte', 'bean', 'cookie', 'muffin', 'bagel', 'donut', 'waffle', 'pudding', 'jelly', 'candy', 'sugar', 'honey', 'berry',
  'blue', 'red', 'jade', 'onyx', 'ruby', 'amber', 'ivory', 'cyan', 'indigo', 'violet', 'silver', 'gold', 'night', 'dawn', 'dusk',
  'ninja', 'pirate', 'knight', 'ranger', 'bard', 'rogue', 'monk', 'druid', 'mage', 'hero', 'ghost', 'shadow', 'dream', 'lucky', 'happy',
];

const pick = <T>(a: readonly T[], rng: () => number): T => a[Math.floor(rng() * a.length)]!;
const cap = (w: string) => w[0]!.toUpperCase() + w.slice(1);

/** docs/SPEC-bot-looks.md §2: the share of guest names (`Guest_XXXXXX`) by the bot's level. */
export function guestNameChance(level: number): number {
  return level < 5 ? 0.3 : level < 10 ? 0.15 : level < 20 ? 0.05 : 0.02;
}

/** One name in a player's style (docs/SPEC-bot-looks.md §2), within the handle rules; or a guest name. */
function oneName(level: number, rng: () => number): string {
  if (rng() < guestNameChance(level)) {
    return GUEST_HANDLE_PREFIX + Math.floor(rng() * 16 ** GUEST_HANDLE_HEX).toString(16).toUpperCase().padStart(GUEST_HANDLE_HEX, '0');
  }
  const r = rng();
  if (r < 0.4) return pick(WORDS, rng);
  if (r < 0.65) return rng() < 0.5 ? pick(FIRST_NAMES, rng) : cap(pick(WORDS, rng));
  if (r < 0.8) return pick(WORDS, rng) + String(Math.floor(rng() * 100)).padStart(2, '0');
  if (r < 0.9) return `${pick(WORDS, rng)}_${pick(WORDS, rng)}`;
  return cap(pick(WORDS, rng)) + cap(pick(WORDS, rng));
}

/**
 * A fill bot's name, none of `avoid` (case-insensitive), e.g. the nicks already in the room. docs/SPEC-bot-looks.md §2: by its
 * level some are guest names, the rest in the styles real players pick, always a valid handle (or a guest name).
 */
export function randomBotName(avoid: Iterable<string> = [], level = 1, rng: () => number = Math.random): string {
  const taken = new Set([...avoid].map((n) => n.toLowerCase()));
  for (let i = 0; i < 50; i++) {
    const n = oneName(level, rng);
    const ok = n.startsWith(GUEST_HANDLE_PREFIX) || (n.length <= HANDLE_MAX && validateHandle(n) === null);
    if (ok && !taken.has(n.toLowerCase())) return n;
  }
  return pick(FIRST_NAMES.filter((n) => !taken.has(n.toLowerCase())), rng) ?? pick(FIRST_NAMES, rng);
}
