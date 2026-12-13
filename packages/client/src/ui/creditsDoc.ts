/**
 * docs/SPEC-embed-crazygames.md §1.4: the credits files (assets/CREDITS-*.md) read into blocks for the settings panel.
 * Only what those files use: `#` headings, paragraphs, `-` lists, pipe tables; inline `code`, **bold**, *italic* and
 * [label](target) (the label only: nothing in the panel is a link). DOM-free.
 */

export type Inline = { kind: 'text' | 'code' | 'bold' | 'em'; text: string };

export type Block =
  | { kind: 'heading'; level: number; text: Inline[] }
  | { kind: 'para'; text: Inline[] }
  | { kind: 'list'; items: Inline[][] }
  | { kind: 'table'; head: Inline[][]; rows: Inline[][][] };

// code first (nothing inside it is markup), then bold, a link's label, *italic*, and _italic_ only between non-word characters (file names keep their underscores)
const INLINE = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\([^)]*\)|\*([^*\s][^*]*)\*|(?<![\w])_([^_\s][^_]*)_(?![\w])/g;

export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  const text = (s: string) => {
    if (!s) return;
    const last = out[out.length - 1];
    if (last?.kind === 'text') last.text += s;
    else out.push({ kind: 'text', text: s });
  };
  let at = 0;
  for (const m of src.matchAll(INLINE)) {
    text(src.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[1] !== undefined) out.push({ kind: 'code', text: m[1] });
    else if (m[2] !== undefined) out.push({ kind: 'bold', text: m[2] });
    else if (m[3] !== undefined) text(m[3]);
    else out.push({ kind: 'em', text: (m[4] ?? m[5])! });
  }
  text(src.slice(at));
  return out;
}

/** A table row's cells: split on `|` outside `code`. */
function cells(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let code = false;
  for (const ch of line.trim().replace(/^\|/, '').replace(/\|$/, '')) {
    if (ch === '`') code = !code;
    if (ch === '|' && !code) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

const isRule = (line: string) => /^\|?[\s:|-]+\|?$/.test(line) && line.includes('-');

export function parseCredits(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      out.push({ kind: 'heading', level: h[1]!.length, text: parseInline(h[2]!.trim()) });
      i++;
    } else if (line.startsWith('|')) {
      const rows: string[][] = [];
      for (; i < lines.length && lines[i]!.startsWith('|'); i++) if (!isRule(lines[i]!)) rows.push(cells(lines[i]!));
      const [head = [], ...rest] = rows;
      // every row as wide as the head: a row with more cells keeps them in its last one, a shorter row gets empty cells
      const n = head.length;
      const fit = (r: string[]) => (r.length > n ? [...r.slice(0, n - 1), r.slice(n - 1).join(' — ')] : [...r, ...Array<string>(n - r.length).fill('')]);
      out.push({ kind: 'table', head: head.map(parseInline), rows: rest.map((r) => fit(r).map(parseInline)) });
    } else if (/^[-*]\s+/.test(line)) {
      const items: Inline[][] = [];
      for (; i < lines.length && /^[-*]\s+/.test(lines[i]!); i++) items.push(parseInline(lines[i]!.replace(/^[-*]\s+/, '')));
      out.push({ kind: 'list', items });
    } else {
      const para: string[] = [];
      for (; i < lines.length && lines[i]!.trim() && !/^(#{1,6}\s|\||[-*]\s)/.test(lines[i]!); i++) para.push(lines[i]!.trim());
      out.push({ kind: 'para', text: parseInline(para.join(' ')) });
    }
  }
  return out;
}
