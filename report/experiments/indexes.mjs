// 報告 3.4：索引實驗。把資料庫複製到資料庫旁的暫存資料夾、放大 SCALE 倍（複製對局與玩家紀錄，每份換一批帳號 id），
// 每個查詢先在有索引時跑 5 次，再於交易中 DROP INDEX 後跑 5 次，最後 ROLLBACK（索引原封不動）。
// 也印出兩種情況下 EXPLAIN QUERY PLAN 的差異。原本的資料庫只會被讀取。
//
//   npm run report:indexes                     預設 data/typewizard.sqlite，SCALE=50
//   SCALE=10 npm run report:indexes -- --db <path>
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const i = process.argv.indexOf('--db');
const src = resolve(i > 0 ? process.argv[i + 1] : 'data/typewizard.sqlite');
const SCALE = Number(process.env.SCALE ?? 50);
if (!existsSync(src)) {
  console.error(`indexes: 找不到 ${src}。先執行 npm run db:seed-demo。`);
  process.exit(1);
}
const dir = mkdtempSync(join(dirname(src), '.tw-indexes-'));
const file = join(dir, 'scaled.sqlite');
try {
  new DatabaseSync(src, { readOnly: true }).exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = OFF; PRAGMA journal_mode = WAL;');
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const user = db.prepare('SELECT user_id FROM match_players WHERE user_id IS NOT NULL GROUP BY user_id ORDER BY count(*) DESC LIMIT 1').get().user_id;
  const maxUser = db.prepare('SELECT max(id) AS m FROM users').get().m;
  // 放大：第 k 份的 match id 加上 "-k"，帳號 id 加上 k × maxUser（所以「這位玩家」的紀錄數不變，總量變 SCALE 倍）
  const mc = cols('matches').filter((c) => c !== 'rowid');
  const pc = cols('match_players');
  db.exec('BEGIN');
  for (let k = 1; k < SCALE; k++) {
    db.exec(`INSERT INTO matches (${mc.join(',')}) SELECT ${mc.map((c) => (c === 'id' || c === 'room_id' ? `${c} || '-${k}'` : c)).join(',')} FROM matches WHERE id NOT LIKE '%-%-%-%-%-%'`);
    db.exec(`INSERT INTO match_players (${pc.join(',')}) SELECT ${pc.map((c) => (c === 'match_id' ? `match_id || '-${k}'` : c === 'user_id' ? `user_id + ${k * maxUser}` : c)).join(',')} FROM match_players WHERE match_id NOT LIKE '%-%-%-%-%-%'`);
  }
  db.exec('COMMIT');
  db.exec('ANALYZE');
  const n = (t) => db.prepare(`SELECT count(*) AS n FROM ${t}`).get().n;
  console.log(`放大 ${SCALE} 倍：matches ${n('matches')} 列、match_players ${n('match_players')} 列；測試帳號 id = ${user}\n`);

  const since = db.prepare("SELECT datetime(max(started_at), '-7 days') AS s FROM matches").get().s;
  const cases = [
    {
      name: '最近 40 場對局',
      index: 'match_players_user',
      sql: `SELECT m.id, m.ended_at, mp.weapon, mp.result FROM match_players mp JOIN matches m ON m.id = mp.match_id
            WHERE mp.user_id = ? AND m.private = 0 ORDER BY m.ended_at DESC, m.rowid DESC LIMIT 40`,
      args: [user],
    },
    {
      name: '各武器表現',
      index: 'match_players_user',
      sql: `SELECT mp.weapon, count(*), sum(mp.result = 'win'), avg(mp.wpm) FROM match_players mp JOIN matches m ON m.id = mp.match_id
            WHERE mp.user_id = ? AND m.private = 0 GROUP BY mp.weapon`,
      args: [user],
    },
    {
      name: '最近 7 天每日對局數',
      index: 'matches_started_at',
      sql: `SELECT date(started_at) AS d, count(*) FROM matches WHERE started_at >= ? GROUP BY d`,
      args: [since],
    },
  ];
  const time = (sql, args) => {
    const st = db.prepare(sql);
    st.all(...args); // 暖機
    return Array.from({ length: 5 }, () => {
      const t0 = performance.now();
      st.all(...args);
      return performance.now() - t0;
    });
  };
  const plan = (sql, args) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map((r) => r.detail).join('；');
  const fmt = (xs) => `${xs.map((x) => x.toFixed(2)).join(' ')}  平均 ${(xs.reduce((a, b) => a + b) / xs.length).toFixed(2)} ms`;
  for (const c of cases) {
    const withIdx = time(c.sql, c.args);
    const planWith = plan(c.sql, c.args);
    db.exec('BEGIN');
    db.exec(`DROP INDEX ${c.index}`);
    const without = time(c.sql, c.args);
    const planWithout = plan(c.sql, c.args);
    db.exec('ROLLBACK');
    console.log(`== ${c.name}（${c.index}）`);
    console.log(`  有索引  ${fmt(withIdx)}\n          ${planWith}`);
    console.log(`  移除後  ${fmt(without)}\n          ${planWithout}\n`);
  }
  db.close();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
