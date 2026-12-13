/**
 * docs/SPEC-pve-grimoire.md §2 (appendix 伺服器: 書的總數): the whole book, worked out once at startup from the list the
 * dungeon names from (the one `DungeonRuns` hands its rooms) with the shared `grimoireWords`. The sink and the reads
 * only ever count an account's recorded words through it: a recorded word the list no longer has stays in the table but
 * is not in the book (not counted, not listed) — back in the book the day the list has it again.
 */
import { grimoireWords } from '@typewizard/shared';

export class Grimoire {
  private readonly words: ReadonlySet<string>;
  /** `GrimoireBook.totals`: how many of the book's words start with each letter (a letter with none is absent). */
  readonly totals: Readonly<Record<string, number>>;

  constructor(list: readonly string[]) {
    this.words = new Set(grimoireWords(list));
    const totals: Record<string, number> = {};
    for (const w of [...this.words].sort()) totals[w[0]!] = (totals[w[0]!] ?? 0) + 1;
    this.totals = totals;
  }

  /** How many words the whole book has (`GrimoireCount.total`). */
  get total(): number {
    return this.words.size;
  }

  /** `word` (lower case) is in the book now. */
  has(word: string): boolean {
    return this.words.has(word);
  }
}
