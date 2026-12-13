// 報告 3.6：併行控制實驗。兩條連線（兩個執行緒）同時替同一位玩家買東西：餘額 100，A 買 80 元的物品，B 買 50 元的物品。
// 分別用 BEGIN（DEFERRED）與 BEGIN IMMEDIATE 各跑一次，印出時間軸與最後的資料。資料庫是暫存檔，跑完刪除。
//
//   npm run report:race
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const open = (file) => {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 2000;');
  return db;
};

/** 一次購買：讀餘額 → 不夠就回報 → 夠就扣款、加物品、寫流水帳。step() 用來和另一條連線對齊時間軸。 */
function buy(db, who, item, price, begin, log, step) {
  try {
    log(`${who}：送出 ${begin}`);
    db.exec(begin);
    log(`${who}：取得交易`);
    step('begun');
    const coins = db.prepare('SELECT coins FROM users WHERE id = 1').get().coins;
    log(`${who}：讀到餘額 ${coins}`);
    step('read');
    if (coins < price) {
      db.exec('ROLLBACK');
      log(`${who}：餘額不足，ROLLBACK（回報「餘額不足」）`);
      return 'insufficient';
    }
    db.prepare('UPDATE users SET coins = coins - ? WHERE id = 1').run(price);
    db.prepare('INSERT INTO user_items (user_id, item) VALUES (1, ?)').run(item);
    db.prepare("INSERT INTO coin_ledger (user_id, delta, kind) VALUES (1, ?, 'buy')").run(-price);
    db.exec('COMMIT');
    log(`${who}：扣款 ${price}、新增物品與流水帳，COMMIT`);
    return 'ok';
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK');
    log(`${who}：失敗 ${e.errcode ?? ''} "${e.message}"，ROLLBACK`);
    return 'error';
  }
}

if (!isMainThread) {
  // B：等 A 讀完餘額再開始
  const { file, begin, sab } = workerData;
  const flag = new Int32Array(sab);
  const db = open(file);
  const t0 = Number(workerData.t0);
  const log = (s) => parentPort.postMessage(`${(performance.timeOrigin + performance.now() - t0).toFixed(1).padStart(7)} ms  ${s}`);
  Atomics.wait(flag, 0, 0); // A 已經開始交易並讀了餘額
  const r = buy(db, 'B', 'hat', 50, begin, log, (s) => {
    if (s === 'read') {
      Atomics.store(flag, 1, 1); // 通知 A：B 也讀完了（DEFERRED 時才會走到這裡）
      Atomics.notify(flag, 1);
      Atomics.wait(flag, 2, 0, 3000); // 等 A COMMIT
    }
  });
  db.close();
  parentPort.postMessage({ done: r });
} else {
  const dir = mkdtempSync(join(tmpdir(), 'tw-race-'));
  try {
    for (const begin of ['BEGIN', 'BEGIN IMMEDIATE']) {
      const file = join(dir, `${begin.replace(' ', '_')}.sqlite`);
      const setup = open(file);
      setup.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, coins INTEGER NOT NULL CHECK (coins >= 0));
                  CREATE TABLE user_items (user_id INTEGER, item TEXT, PRIMARY KEY (user_id, item));
                  CREATE TABLE coin_ledger (id INTEGER PRIMARY KEY, user_id INTEGER, delta INTEGER, kind TEXT);
                  INSERT INTO users VALUES (1, 100); INSERT INTO coin_ledger (user_id, delta, kind) VALUES (1, 100, 'match');`);
      setup.close();
      const sab = new SharedArrayBuffer(12);
      const flag = new Int32Array(sab);
      const t0 = performance.timeOrigin + performance.now();
      const lines = [];
      const log = (s) => lines.push(`${(performance.timeOrigin + performance.now() - t0).toFixed(1).padStart(7)} ms  ${s}`);
      const worker = new Worker(new URL(import.meta.url), { workerData: { file, begin, sab, t0: String(t0) } });
      const bDone = new Promise((res) => worker.on('message', (m) => (typeof m === 'string' ? lines.push(m) : res(m.done))));
      const db = open(file);
      const a = buy(db, 'A', 'staff', 80, begin, log, (s) => {
        if (s === 'read') {
          Atomics.store(flag, 0, 1); // 讓 B 開始
          Atomics.notify(flag, 0);
          // DEFERRED：等 B 也讀到 100；IMMEDIATE：B 被擋在 BEGIN，等不到，300 ms 後繼續
          Atomics.wait(flag, 1, 0, 300);
        }
      });
      Atomics.store(flag, 2, 1);
      Atomics.notify(flag, 2);
      const b = await bDone;
      await worker.terminate();
      const end = db.prepare('SELECT (SELECT coins FROM users) AS coins, (SELECT count(*) FROM user_items) AS items, (SELECT sum(delta) FROM coin_ledger) AS ledger').get();
      db.close();
      lines.sort((x, y) => parseFloat(x) - parseFloat(y)); // 依時間排序（穩定排序：同一毫秒維持各連線自己的先後）
      console.log(`== ${begin === 'BEGIN' ? 'BEGIN（DEFERRED）' : 'BEGIN IMMEDIATE'}`);
      for (const l of lines) console.log(`  ${l}`);
      console.log(`  結果：A ${a}、B ${b}；最後餘額 ${end.coins}、物品 ${end.items} 件、流水帳合計 ${end.ledger}\n`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
