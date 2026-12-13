# Word list sources

Built by `npm run words:build` (`scripts/words-build.mjs`). Downloads go to `data/words/src/` (not in the repo)
and must match the sha256 below; a changed upstream file stops the build until it is re-pinned in the script.

## Norvig, Natural Language Corpus Data: count_1w.txt (Google Web Trillion Word Corpus, top 1/3 million words)

- URL: https://norvig.com/ngrams/count_1w.txt
- Pin: not versioned: pinned by sha256 only
- License: MIT (Peter Norvig, "Natural Language Corpus Data", in Beautiful Data, 2009)
- sha256 (`src/count_1w.txt`): `51df159fd3de12b20e403c108f526e96dbd723d9cabdd5f17955cdc16059e690`

## ENABLE word list (Enhanced North American Benchmark LEXicon), via github.com/dolph/dictionary

- URL: https://raw.githubusercontent.com/dolph/dictionary/233d25a56b9ac8bef906916ccf091a976995cce0/enable1.txt
- Pin: commit 233d25a56b9ac8bef906916ccf091a976995cce0
- License: public domain
- sha256 (`src/enable1.txt`): `3f16130220645692ed49c7134e24a18504c2ca55b3c012f7290e3e77c63b1a89`

## List of Dirty, Naughty, Obscene, and Otherwise Bad Words (LDNOOBW), English list `en`

- URL: https://raw.githubusercontent.com/LDNOOBW/List-of-Dirty-Naughty-Obscene-and-Otherwise-Bad-Words/4638b970cb8d9d82789564fcba1f4a1eb508ff1a/en
- Pin: commit 4638b970cb8d9d82789564fcba1f4a1eb508ff1a
- License: CC-BY-4.0, © Shutterstock, Inc. and contributors
- sha256 (`src/ldnoobw-en.txt`): `af851ecef1d5f212caba17339b12ac39cc2fef7d78c74876f67237644fcee8bd`

## Attribution

- Blocklist: "List of Dirty, Naughty, Obscene, and Otherwise Bad Words" by Shutterstock, Inc. and contributors,
  https://github.com/LDNOOBW/List-of-Dirty-Naughty-Obscene-and-Otherwise-Bad-Words, licensed under CC BY 4.0
  (https://creativecommons.org/licenses/by/4.0/). Used to filter words; phrases are skipped and simple
  inflections (-s, -es, -ed, -ing) of each entry are blocked too.
- Handle blocklist (`block-names.txt`, SPEC-name-moderation): the same LDNOOBW list ∪ `block-extra.txt`, single a–z
  words only, lowercased, no inflections; the server refuses account names that contain one (rules in `docs/OPS.md`).
  `block-names-strong.txt` is hand-written (not built): word stems matched anywhere in a name, repeated letters allowed.
- Dictionary: ENABLE (Enhanced North American Benchmark LEXicon), public domain.
- Word frequencies: Peter Norvig, "Natural Language Corpus Data" (Beautiful Data, O'Reilly 2009), derived from the
  Google Web Trillion Word Corpus, https://norvig.com/ngrams/.
- 7000 words (`v7000-L*.txt`, when present): owner-provided `src/v7000.tsv` (CEEC — College Entrance Examination Center, Taiwan — 高中英文參考詞彙表, levels 1–6;
  the list CEEC publishes for exam candidates; committed on the owner's decision 2026-10-31). The owner made the tsv from `1.txt`…`6.txt`
  (one entry per line; kept in `src/v7000-raw/` with the converter): variants expanded (`a/an` → a, an;
  `agree(ment)` → agree, agreement; `he (him, his, himself)` → he, him, his, himself); 11 entries with dots, hyphens,
  apostrophes or accents dropped (a.m., p.m., Mr., Mrs., Ms., O.K., o'clock, T-shirt, café, fiancé, ma'am; the plain
  am, pm, ok, okay, cafe, fiance, madam are in). This script then drops 1- and 15+-letter words; the blocklist is not applied to this list.
- Tier 0 (`tier0.txt`, docs/SPEC-first-match-teaches.md): the 26 letters a–z, written by this script from no source. `first2.txt`
  and `first3.txt` (hand-written, not built; docs/SPEC-game-guide.md §1.7): the two- and three-letter words of a new account's
  game guide — Tier 0 + `first2.txt` is its first match (`guide1`), + `first3.txt` its second (`guide2`).
- Soft delete (`soft-delete.txt`, hand-written): sensitive words dropped from std and tier1–8 (the 7000 words keep them), with
  their -s (-es after s/x/z/ch/sh), -ed and -ing forms; the sources keep them, so removing a line and rebuilding brings a word back.

## Last build

built: 2026-12-08

- Candidates (count_1w ∩ ENABLE, 2–14 letters, not blocked): 77060; blocked: 272; soft-deleted: 82
- 7000 words: built: 6173 words; dropped 0 (not a–z: spaces, hyphens, apostrophes…), 7 (length), 0 (bad level); not blocklisted

| list | letters | rank ≤ | words | mean length |
|---|---|---|---|---|
| std | 4–9 | 8000 | 5278 | 6.36 |
| tier0 | 1 | — | 26 | 1.00 |
| tier1 | 2–4 | 2000 | 508 | 3.55 |
| tier2 | 3–5 | 3000 | 1049 | 4.26 |
| tier3 | 4–6 | 5000 | 1965 | 5.06 |
| tier4 | 4–7 | 8000 | 3849 | 5.59 |
| tier5 | 5–8 | 12000 | 5506 | 6.46 |
| tier6 | 6–9 | 20000 | 8269 | 7.38 |
| tier7 | 7–11 | 30000 | 11459 | 8.53 |
| tier8 | 8–14 | 50000 | 14760 | 9.61 |
