// 執行報告用的 SQL 檔（report/sql/），以唯讀方式開資料庫，把結果印成表格。只用 Node 內建的 node:sqlite。
//
//   npm run report:sql                          執行 report/sql/ 底下全部的 .sql
//   npm run report:sql -- report/sql/analysis   只執行一個資料夾（或指定幾個 .sql 檔）
//   npm run report:sql -- --db <path>           別的資料庫（預設 data/typewizard.sqlite）
//   npm run report:sql -- --user 5              :user 參數（預設：對局最多的帳號）
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const dbFile = resolve(opt('--db') ?? process.env.MATCH_DB_FILE ?? 'data/typewizard.sqlite');
const userArg = opt('--user');
if (!existsSync(dbFile)) {
  console.error(`report-sql: 找不到 ${dbFile}。先執行 npm run db:seed-demo 產生示範資料。`);
  process.exit(1);
}

const files = (p) => (statSync(p).isDirectory() ? readdirSync(p).sort().flatMap((f) => files(join(p, f))) : p.endsWith('.sql') ? [p] : []);
const targets = (args.length ? args : ['report/sql']).flatMap((p) => files(resolve(p)));

const db = new DatabaseSync(dbFile, { readOnly: true });
const user =
  userArg !== undefined
    ? Number(userArg)
    : db.prepare('SELECT user_id FROM match_players WHERE user_id IS NOT NULL GROUP BY user_id ORDER BY count(*) DESC LIMIT 1').get()?.user_id ?? 1;

const cell = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' && !Number.isInteger(v) ? String(Math.round(v * 100) / 100) : String(v));
// 中日韓文字佔兩格
const width = (s) => [...s].reduce((n, ch) => n + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1), 0);
const pad = (s, w) => s + ' '.repeat(Math.max(0, w - width(s)));

function print(rows) {
  if (!rows.length) return console.log('(0 列)\n');
  const cols = Object.keys(rows[0]);
  const data = rows.map((r) => cols.map((c) => cell(r[c])));
  const ws = cols.map((c, i) => Math.max(width(c), ...data.map((d) => width(d[i]))));
  const line = (xs) => xs.map((x, i) => pad(x, ws[i])).join('  ');
  console.log(line(cols));
  console.log(ws.map((w) => '-'.repeat(w)).join('  '));
  for (const d of data) console.log(line(d));
  console.log(`(${rows.length} 列)\n`);
}

console.log(`資料庫：${dbFile}（:user = ${user}）\n`);
for (const f of targets) {
  const sql = readFileSync(f, 'utf8');
  const title = sql.split('\n').find((l) => l.startsWith('--'))?.replace(/^--\s*/, '') ?? '';
  console.log(`== ${relative(process.cwd(), f)}  ${title}`);
  const t0 = performance.now();
  const st = db.prepare(sql);
  const rows = sql.includes(':user') ? st.all({ user }) : st.all();
  print(rows);
  console.log(`   （${(performance.now() - t0).toFixed(1)} ms）\n`);
}
db.close();
