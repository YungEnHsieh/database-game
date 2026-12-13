/**
 * SPEC-name-moderation §1.2: the account-name blocklist (English only; the lists stay on the server).
 * A name is checked twice — lowercased as is, and with digits read as letters (0→o 1→i 3→e 4→a 5→s 7→t) —
 * and refused when any rule hits either form:
 *   A  a stem of block-names-strong.txt anywhere in the name without `_` and digits, each letter allowed to repeat;
 *   B  a block-names.txt word of 6+ letters anywhere in the name without `_` and digits;
 *   C  a shorter block-names.txt word equal to a whole segment (split at `_`, digits and lower→Upper).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WORDS_DIR } from '../words.js';

const LEET: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't' };
const LONG = 6;

function readList(file: string): string[] {
  const out = new Set<string>();
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const w = line.trim().toLowerCase();
    if (w && !w.startsWith('#') && /^[a-z]+$/.test(w)) out.add(w);
  }
  return [...out];
}

export class NameFilter {
  /** No lists: everything passes. */
  static readonly none = new NameFilter([], []);

  private readonly stems: RegExp[];
  private readonly long: string[];
  private readonly short: Set<string>;

  constructor(strong: readonly string[], words: readonly string[]) {
    this.stems = strong.map((s) => new RegExp([...s].map((c) => `${c}+`).join('')));
    this.long = words.filter((w) => w.length >= LONG);
    this.short = new Set(words.filter((w) => w.length < LONG));
  }

  /**
   * block-names-strong.txt and block-names.txt from `dir` (the word lists' directory). A missing file → that list is
   * empty and one warning is printed (the server starts as usual; with neither file nothing is filtered).
   */
  static load(dir = WORDS_DIR): NameFilter {
    const get = (name: string): string[] => {
      const file = join(dir, name);
      if (existsSync(file)) return readList(file);
      console.warn(`[names] ${file} not found: account names are not checked against it`);
      return [];
    };
    return new NameFilter(get('block-names-strong.txt'), get('block-names.txt'));
  }

  /** true when `name` may not be used. */
  blocked(name: string): boolean {
    const forms = [name, name.replace(/[0-9]/g, (d) => LEET[d] ?? d)];
    return forms.some((f) => this.hit(f));
  }

  private hit(form: string): boolean {
    const squashed = form.toLowerCase().replace(/[_0-9]/g, '');
    if (this.stems.some((re) => re.test(squashed))) return true;
    if (this.long.some((w) => squashed.includes(w))) return true;
    // Segments: at `_` and digits, and between a lower-case and an upper-case letter (FuckYou → Fuck, You).
    const segments = form.replace(/([a-z])(?=[A-Z])/g, '$1_').split(/[_0-9]+/);
    return segments.some((s) => s && this.short.has(s.toLowerCase()));
  }
}
