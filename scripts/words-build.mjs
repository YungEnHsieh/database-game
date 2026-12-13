#!/usr/bin/env node
/**
 * v2.23 §1.4 (npm run words:build): builds data/words/{std,tier1..8}.txt (and v7000-L1..6.txt when
 * data/words/src/v7000.tsv is there) from three pinned downloads, and tier0.txt (docs/SPEC-first-match-teaches.md §1.3: the
 * 26 letters a–z, from no source). data/words/first2.txt and first3.txt (docs/SPEC-game-guide.md §1.7) are hand-written and not built here.
 *   - frequency rank: Norvig count_1w.txt (line number = rank)
 *   - dictionary: ENABLE enable1.txt (public domain)
 *   - blocklist: LDNOOBW English list (CC-BY-4.0) ∪ data/words/block-extra.txt
 *     (also written as data/words/block-names.txt, the server's handle blocklist — SPEC-name-moderation)
 *   - soft delete: data/words/soft-delete.txt, dropped from std and tier1..8 (not the 7000 words, not handles)
 * Downloads land in data/words/src/ (gitignored) and are checked against the sha256 below; a file
 * that is already there with the right hash is not fetched again. Output is deterministic: a file
 * whose words and statistics did not change keeps its old header date, so two runs give a clean
 * `git diff`. Node built-ins only.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'words');
const SRC = join(DIR, 'src');

const SOURCES = [
  {
    key: 'freq',
    file: 'count_1w.txt',
    name: 'Norvig, Natural Language Corpus Data: count_1w.txt (Google Web Trillion Word Corpus, top 1/3 million words)',
    url: 'https://norvig.com/ngrams/count_1w.txt',
    pin: 'not versioned: pinned by sha256 only',
    license: 'MIT (Peter Norvig, "Natural Language Corpus Data", in Beautiful Data, 2009)',
    sha256: '51df159fd3de12b20e403c108f526e96dbd723d9cabdd5f17955cdc16059e690',
  },
  {
    key: 'dict',
    file: 'enable1.txt',
    name: 'ENABLE word list (Enhanced North American Benchmark LEXicon), via github.com/dolph/dictionary',
    url: 'https://raw.githubusercontent.com/dolph/dictionary/233d25a56b9ac8bef906916ccf091a976995cce0/enable1.txt',
    pin: 'commit 233d25a56b9ac8bef906916ccf091a976995cce0',
    license: 'public domain',
    sha256: '3f16130220645692ed49c7134e24a18504c2ca55b3c012f7290e3e77c63b1a89',
  },
  {
    key: 'block',
    file: 'ldnoobw-en.txt',
    name: 'List of Dirty, Naughty, Obscene, and Otherwise Bad Words (LDNOOBW), English list `en`',
    url: 'https://raw.githubusercontent.com/LDNOOBW/List-of-Dirty-Naughty-Obscene-and-Otherwise-Bad-Words/4638b970cb8d9d82789564fcba1f4a1eb508ff1a/en',
    pin: 'commit 4638b970cb8d9d82789564fcba1f4a1eb508ff1a',
    license: 'CC-BY-4.0, © Shutterstock, Inc. and contributors',
    sha256: 'af851ecef1d5f212caba17339b12ac39cc2fef7d78c74876f67237644fcee8bd',
  },
];

/**
 * §1.2: [tier, min len, max len, rank cap]. Windows are fixed; only the caps may be tuned.
 * The windows must equal WORD_TIER_LENGTHS in packages/shared/src/constants.ts (server/test/words.test.ts checks the files against it).
 */
const TIERS = [
  [1, 2, 4, 2_000],
  [2, 3, 5, 3_000],
  [3, 4, 6, 5_000],
  [4, 4, 7, 8_000],
  [5, 5, 8, 12_000],
  [6, 6, 9, 20_000],
  [7, 7, 11, 30_000],
  [8, 8, 14, 50_000],
];
const STD = { min: 4, max: 9, rank: 8_000 };
const MIN_LEN = 2;
const MAX_LEN = 14;
const V7000_LEVELS = 6;
/** First tier the "no length over 40%" invariant applies to (see the check below). */
const SHARE_CHECK_FROM = 3;

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const lines = (text) => text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));

async function fetchSource(s) {
  const path = join(SRC, s.file);
  if (existsSync(path) && sha256(readFileSync(path)) === s.sha256) return readFileSync(path, 'utf8');
  console.log(`download ${s.url}`);
  const res = await fetch(s.url);
  if (!res.ok) throw new Error(`${s.url}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const got = sha256(buf);
  if (got !== s.sha256) throw new Error(`${s.file}: sha256 ${got}, expected ${s.sha256} (source changed: re-pin it)`);
  writeFileSync(path, buf);
  return buf.toString('utf8');
}

/** Exact entries plus simple inflections (-s, -es, -ed/-d, -ing) of every single-word entry. */
function blocklist(ldnoobw, extra) {
  const set = new Set();
  for (const raw of [...lines(ldnoobw), ...lines(extra)]) {
    const w = raw.toLowerCase();
    if (!/^[a-z]+$/.test(w)) continue; // phrases, symbols
    set.add(w);
    const stem = w.endsWith('e') ? w.slice(0, -1) : w;
    for (const f of [w + 's', w + 'es', stem + 'ed', stem + 'ing']) set.add(f);
  }
  return set;
}

function stats(words) {
  const hist = new Map();
  let sum = 0;
  for (const w of words) {
    hist.set(w.length, (hist.get(w.length) ?? 0) + 1);
    sum += w.length;
  }
  const mean = words.length ? sum / words.length : 0;
  const rows = [...hist.keys()].sort((a, b) => a - b).map((len) => {
    const n = hist.get(len);
    return { len, n, pct: Math.round((100 * n) / words.length) };
  });
  return { count: words.length, mean, rows, maxShare: Math.max(0, ...rows.map((r) => r.n / words.length)) };
}

const builtDate = new Date().toISOString().slice(0, 10);
const DATE_RE = /^# built: .*$/m;

/** Writes `body` unless the file already has it with only the date line different. */
function writeStable(path, header, words) {
  const text = `${header.map((h) => `# ${h}`).join('\n')}\n${words.join('\n')}\n`;
  if (existsSync(path)) {
    const old = readFileSync(path, 'utf8');
    if (old.replace(DATE_RE, '') === text.replace(DATE_RE, '')) return false;
  }
  writeFileSync(path, text);
  return true;
}

function headerFor(title, source, words) {
  const s = stats(words);
  return [
    `typeWizard word list: ${title}`,
    `source: ${source} (see SOURCES.md)`,
    `built: ${builtDate} by npm run words:build`,
    `words: ${s.count}, mean length ${s.mean.toFixed(2)}`,
    ...s.rows.map((r) => `len ${r.len}: ${r.n} (${r.pct}%)`),
  ];
}

function report(name, words) {
  const s = stats(words);
  console.log(`${name.padEnd(9)} ${String(s.count).padStart(6)} words, mean ${s.mean.toFixed(2)}  ` + s.rows.map((r) => `${r.len}:${r.n}`).join(' '));
}

mkdirSync(SRC, { recursive: true });
const [freqText, dictText, blockText] = await Promise.all(SOURCES.map(fetchSource));
const extraPath = join(DIR, 'block-extra.txt');
const block = blocklist(blockText, existsSync(extraPath) ? readFileSync(extraPath, 'utf8') : '');
const dict = new Set(lines(dictText));
const softPath = join(DIR, 'soft-delete.txt');
/** Soft delete: entries plus -s, -es (only after s/x/z/ch/sh, so heroin keeps heroines), -ed/-d, -ing. */
function softList(text) {
  const set = new Set();
  const keep = [];
  for (const l of lines(text).map((x) => x.toLowerCase())) {
    if (/^![a-z]+$/.test(l)) keep.push(l.slice(1)); // "!word": keep this exact word
    if (!/^[a-z]+$/.test(l)) continue;
    const stem = l.endsWith('e') ? l.slice(0, -1) : l;
    for (const f of [l, l + (/(s|x|z|ch|sh)$/.test(l) ? 'es' : 's'), stem + 'ed', stem + 'ing']) set.add(f);
  }
  for (const w of keep) set.delete(w);
  return set;
}
const soft = softList(existsSync(softPath) ? readFileSync(softPath, 'utf8') : '');
let softDropped = 0;

// Candidates in rank order (rank = 1-based line number in count_1w.txt).
const cands = [];
let blocked = 0;
freqText.split('\n').forEach((line, i) => {
  const w = line.split('\t')[0];
  if (!/^[a-z]+$/.test(w) || w.length < MIN_LEN || w.length > MAX_LEN || !dict.has(w)) return;
  if (block.has(w)) {
    blocked++;
    return;
  }
  if (soft.has(w)) {
    softDropped++;
    return;
  }
  cands.push({ w, rank: i + 1 });
});
console.log(`candidates: ${cands.length} (count_1w ∩ ENABLE, ${MIN_LEN}–${MAX_LEN} letters); blocked: ${blocked}; soft-deleted: ${softDropped}`);

const pick = (min, max, rank) => cands.filter((c) => c.rank <= rank && c.w.length >= min && c.w.length <= max).map((c) => c.w);
const SRC_LINE = 'Norvig count_1w.txt rank ∩ ENABLE − LDNOOBW − block-extra.txt − soft-delete.txt, ordered by rank';
const outputs = [];

const std = pick(STD.min, STD.max, STD.rank);
outputs.push(['std', `standard (${STD.min}–${STD.max} letters, rank ≤ ${STD.rank})`, std]);
// docs/SPEC-first-match-teaches.md §1.3: Tier 0 = the 26 single letters (the tier invariants below do not apply; its own does)
const tier0 = Array.from({ length: 26 }, (_, i) => String.fromCharCode(97 + i));
outputs.push(['tier0', 'tier 0 (1 letter: a–z)', tier0, 'the 26 letters a–z (no source, no rank)']);
const tierWords = TIERS.map(([t, min, max, rank]) => {
  const words = pick(min, max, rank);
  outputs.push([`tier${t}`, `tier ${t} (${min}–${max} letters, rank ≤ ${rank})`, words]);
  return words;
});

// §1.3 7000 words: word<TAB>level, lowest level wins; no dictionary check and no blocklist (the list is
// an exam board's vocabulary list; LDNOOBW would drop ass, cock, escort, nude, sex, … — §0 2026-10-31).
const v7000Path = join(SRC, 'v7000.tsv');
let v7000Note = 'not built: data/words/src/v7000.tsv not provided';
if (existsSync(v7000Path)) {
  const level = new Map();
  let dropChars = 0, dropLen = 0, dropLevel = 0;
  for (const line of lines(readFileSync(v7000Path, 'utf8'))) {
    const [rawWord = '', rawLevel = ''] = line.split('\t');
    const w = rawWord.trim().toLowerCase();
    const lv = Number(rawLevel.trim());
    if (!/^[a-z]+$/.test(w)) dropChars++;
    else if (w.length < MIN_LEN || w.length > MAX_LEN) dropLen++;
    else if (!Number.isInteger(lv) || lv < 1 || lv > V7000_LEVELS) dropLevel++;
    else if (!level.has(w) || level.get(w) > lv) level.set(w, lv);
  }
  for (let lv = 1; lv <= V7000_LEVELS; lv++) {
    const words = [...level].filter(([, l]) => l === lv).map(([w]) => w);
    outputs.push([`v7000-L${lv}`, `7000 words level ${lv}`, words, 'data/words/src/v7000.tsv (owner-provided), source order, no blocklist']);
  }
  v7000Note = `built: ${level.size} words; dropped ${dropChars} (not a–z: spaces, hyphens, apostrophes…), ${dropLen} (length), ${dropLevel} (bad level); not blocklisted`;
}
console.log(`v7000: ${v7000Note}`);

// The previous build date is kept unless something changed.
let changed = false;
for (const [name, title, words, src] of outputs) {
  if (writeStable(join(DIR, `${name}.txt`), headerFor(title, src ?? SRC_LINE, words), words)) changed = true;
}

// SPEC-name-moderation §1.1: the handle blocklist the server reads (no inflections: it matches substrings).
const nameBlock = [...new Set([...lines(blockText), ...lines(existsSync(extraPath) ? readFileSync(extraPath, 'utf8') : '')]
  .map((w) => w.toLowerCase())
  .filter((w) => /^[a-z]+$/.test(w)))].sort();
const nameBlockHeader = [
  'typeWizard handle blocklist (SPEC-name-moderation §1.1): read by the server to refuse account names',
  'source: LDNOOBW English list ∪ block-extra.txt, single a–z words only, lowercased, sorted (see SOURCES.md)',
  'LDNOOBW: "List of Dirty, Naughty, Obscene, and Otherwise Bad Words" by Shutterstock, Inc. and contributors, CC BY 4.0',
  `built: ${builtDate} by npm run words:build`,
  `words: ${nameBlock.length}`,
];
if (writeStable(join(DIR, 'block-names.txt'), nameBlockHeader, nameBlock)) changed = true;
console.log(`block-names: ${nameBlock.length} words`);
for (const o of outputs) report(o[0], o[2]);

// §1.2 invariants.
const fails = [];
let prevMean = 0;
TIERS.forEach(([t, min, max], i) => {
  const words = tierWords[i];
  const s = stats(words);
  if (s.count < 500) fails.push(`tier ${t}: ${s.count} words < 500`);
  // Tiers 1–2 cannot meet the 40% rule with any single rank cap: ENABLE has 96 two-letter words, so a
  // 2–4 window of ≥ 500 words is ≥ 60% 4-letter; 3–5 never drops under 40.6% (SPEC-v2.23 §7).
  if (t >= SHARE_CHECK_FROM && s.maxShare > 0.4) fails.push(`tier ${t}: one length is ${(100 * s.maxShare).toFixed(1)}% > 40%`);
  if (words.some((w) => w.length < min || w.length > max)) fails.push(`tier ${t}: word outside ${min}–${max}`);
  if (s.mean <= prevMean) fails.push(`tier ${t}: mean ${s.mean.toFixed(2)} not above tier ${t - 1}`);
  prevMean = s.mean;
});
if (std.length < 2000) fails.push(`std: ${std.length} words < 2000`);
if (tier0.length !== 26 || new Set(tier0).size !== 26 || tier0.some((w) => !/^[a-z]$/.test(w))) fails.push('tier 0: not exactly the 26 letters a–z, one letter each');

const sourcesMd = [
  '# Word list sources',
  '',
  'Built by `npm run words:build` (`scripts/words-build.mjs`). Downloads go to `data/words/src/` (not in the repo)',
  'and must match the sha256 below; a changed upstream file stops the build until it is re-pinned in the script.',
  '',
  ...SOURCES.flatMap((s) => [
    `## ${s.name}`,
    '',
    `- URL: ${s.url}`,
    `- Pin: ${s.pin}`,
    `- License: ${s.license}`,
    `- sha256 (\`src/${s.file}\`): \`${s.sha256}\``,
    '',
  ]),
  '## Attribution',
  '',
  '- Blocklist: "List of Dirty, Naughty, Obscene, and Otherwise Bad Words" by Shutterstock, Inc. and contributors,',
  '  https://github.com/LDNOOBW/List-of-Dirty-Naughty-Obscene-and-Otherwise-Bad-Words, licensed under CC BY 4.0',
  '  (https://creativecommons.org/licenses/by/4.0/). Used to filter words; phrases are skipped and simple',
  '  inflections (-s, -es, -ed, -ing) of each entry are blocked too.',
  '- Handle blocklist (`block-names.txt`, SPEC-name-moderation): the same LDNOOBW list ∪ `block-extra.txt`, single a–z',
  '  words only, lowercased, no inflections; the server refuses account names that contain one (rules in `docs/OPS.md`).',
  '  `block-names-strong.txt` is hand-written (not built): word stems matched anywhere in a name, repeated letters allowed.',
  '- Dictionary: ENABLE (Enhanced North American Benchmark LEXicon), public domain.',
  '- Word frequencies: Peter Norvig, "Natural Language Corpus Data" (Beautiful Data, O\'Reilly 2009), derived from the',
  '  Google Web Trillion Word Corpus, https://norvig.com/ngrams/.',
  '- 7000 words (`v7000-L*.txt`, when present): owner-provided `src/v7000.tsv` (CEEC — College Entrance Examination Center, Taiwan — 高中英文參考詞彙表, levels 1–6;',
  '  the list CEEC publishes for exam candidates; committed on the owner\'s decision 2026-10-31). The owner made the tsv from `1.txt`…`6.txt`',
  '  (one entry per line; kept in `src/v7000-raw/` with the converter): variants expanded (`a/an` → a, an;',
  '  `agree(ment)` → agree, agreement; `he (him, his, himself)` → he, him, his, himself); 11 entries with dots, hyphens,',
  '  apostrophes or accents dropped (a.m., p.m., Mr., Mrs., Ms., O.K., o\'clock, T-shirt, café, fiancé, ma\'am; the plain',
  '  am, pm, ok, okay, cafe, fiance, madam are in). This script then drops 1- and 15+-letter words; the blocklist is not applied to this list.',
  '- Tier 0 (`tier0.txt`, docs/SPEC-first-match-teaches.md): the 26 letters a–z, written by this script from no source. `first2.txt`',
  '  and `first3.txt` (hand-written, not built; docs/SPEC-game-guide.md §1.7): the two- and three-letter words of a new account\'s',
  '  game guide — Tier 0 + `first2.txt` is its first match (`guide1`), + `first3.txt` its second (`guide2`).',
  '- Soft delete (`soft-delete.txt`, hand-written): sensitive words dropped from std and tier1–8 (the 7000 words keep them), with',
  '  their -s (-es after s/x/z/ch/sh), -ed and -ing forms; the sources keep them, so removing a line and rebuilding brings a word back.',
  '',
  '## Last build',
  '',
  `built: ${builtDate}`,
  '',
  `- Candidates (count_1w ∩ ENABLE, ${MIN_LEN}–${MAX_LEN} letters, not blocked): ${cands.length}; blocked: ${blocked}; soft-deleted: ${softDropped}`,
  `- 7000 words: ${v7000Note}`,
  '',
  '| list | letters | rank ≤ | words | mean length |',
  '|---|---|---|---|---|',
  `| std | ${STD.min}–${STD.max} | ${STD.rank} | ${std.length} | ${stats(std).mean.toFixed(2)} |`,
  `| tier0 | 1 | — | ${tier0.length} | ${stats(tier0).mean.toFixed(2)} |`,
  ...TIERS.map(([t, min, max, rank], i) => `| tier${t} | ${min}–${max} | ${rank} | ${tierWords[i].length} | ${stats(tierWords[i]).mean.toFixed(2)} |`),
  '',
].join('\n');
const sourcesPath = join(DIR, 'SOURCES.md');
const BUILT_RE = /^built: .*$/m;
if (!existsSync(sourcesPath) || readFileSync(sourcesPath, 'utf8').replace(BUILT_RE, '') !== sourcesMd.replace(BUILT_RE, '')) {
  writeFileSync(sourcesPath, sourcesMd);
}

if (fails.length) {
  console.error(`INVARIANTS FAILED:\n  ${fails.join('\n  ')}`);
  process.exit(1);
}
console.log(changed ? 'word lists updated' : 'word lists unchanged');
