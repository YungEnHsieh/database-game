/**
 * docs/SPEC-word-lists.md: a full account's saved custom word lists (at most WORD_LISTS_MAX) and their share codes.
 * The words are stored parsed (space-separated); every query is scoped to its owner, so another account's id is "not found".
 */
import { randomInt } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ROOM_CODE_ALPHABET, WORD_LIST_CODE_LEN, WORD_LISTS_MAX, type SavedWordList } from '@typewizard/shared';

type Row = Record<string, unknown>;

/** A share code as typed (any case, spaces around) → the canonical code, or null when it cannot be one. */
export function normalizeShareCode(raw: unknown): string | null {
  const s = String(raw ?? '').trim().toUpperCase();
  if (s.length !== WORD_LIST_CODE_LEN) return null;
  for (const c of s) if (!ROOM_CODE_ALPHABET.includes(c)) return null;
  return s;
}

function newCode(): string {
  let s = '';
  for (let i = 0; i < WORD_LIST_CODE_LEN; i++) s += ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)];
  return s;
}

export class WordListQueries {
  constructor(private readonly db: DatabaseSync) {}

  list(userId: number): SavedWordList[] {
    return (this.db.prepare('SELECT id, name, words, share_code, updated_at FROM word_lists WHERE user_id = ? ORDER BY id').all(userId) as Row[]).map((r) => ({
      id: Number(r.id),
      name: r.name as string,
      words: (r.words as string).split(' '),
      shareCode: (r.share_code as string | null) ?? null,
      updatedAt: r.updated_at as string,
    }));
  }

  /** The new list's id; 'full' at WORD_LISTS_MAX. */
  create(userId: number, name: string, words: string[], at: string): number | 'full' {
    const n = Number((this.db.prepare('SELECT COUNT(*) n FROM word_lists WHERE user_id = ?').get(userId) as Row).n);
    if (n >= WORD_LISTS_MAX) return 'full';
    const r = this.db.prepare('INSERT INTO word_lists (user_id, name, words, created_at, updated_at) VALUES (?, ?, ?, ?, ?) RETURNING id').get(userId, name, words.join(' '), at, at) as Row;
    return Number(r.id);
  }

  /** false = not this account's list. */
  update(userId: number, id: number, p: { name?: string; words?: string[] }, at: string): boolean {
    const r = this.db
      .prepare('UPDATE word_lists SET name = coalesce(?, name), words = coalesce(?, words), updated_at = ? WHERE id = ? AND user_id = ?')
      .run(p.name ?? null, p.words?.join(' ') ?? null, at, id, userId);
    return Number(r.changes) === 1;
  }

  remove(userId: number, id: number): boolean {
    return Number(this.db.prepare('DELETE FROM word_lists WHERE id = ? AND user_id = ?').run(id, userId).changes) === 1;
  }

  /** Sharing on (keeps a code already set) or off (forgets it: turning it on again makes a new one); false = not this account's list. */
  share(userId: number, id: number, on: boolean): boolean {
    const row = this.db.prepare('SELECT share_code FROM word_lists WHERE id = ? AND user_id = ?').get(id, userId) as Row | undefined;
    if (!row) return false;
    if (!on) this.db.prepare('UPDATE word_lists SET share_code = NULL WHERE id = ?').run(id);
    else if (row.share_code === null) {
      // ~5×10¹⁰ codes: a collision is a UNIQUE error, try another.
      for (let i = 0; ; i++) {
        try {
          this.db.prepare('UPDATE word_lists SET share_code = ? WHERE id = ?').run(newCode(), id);
          break;
        } catch (err) {
          if (i >= 4 || !/UNIQUE/.test(String((err as Error).message))) throw err;
        }
      }
    }
    return true;
  }

  /** A copy of the shared list (name and words; not shared, no link back) → its id; 'not_found' / 'full'. */
  importCode(userId: number, code: string, at: string): number | 'not_found' | 'full' {
    const src = this.db.prepare('SELECT name, words FROM word_lists WHERE share_code = ?').get(code) as Row | undefined;
    if (!src) return 'not_found';
    return this.create(userId, src.name as string, (src.words as string).split(' '), at);
  }
}
