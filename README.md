# TypeWizard

線上 2D 打字島嶼對戰遊戲（.io 風格），正式站 <https://typewizard.games>。

## 資料庫管理期末專案

資料庫管理 115-1 第七組：謝詠恩、賀新、呂承鴻。

- 報告中的 SQL 與實驗都可以在本機重跑，見下方「重現報告中的查詢與實驗」。
- 這個 repo **不含任何正式站的玩家資料**。報告中的數字來自正式站的備份；在本機請用示範資料（`npm run db:seed-demo`）產生一個結構相同、內容是模擬出來的資料庫。

## 玩法

畫面上有幾座浮空島，每座島有一個英文名字。直接打出島名、按空白或 Enter 送出，就對那座島做動作：

- 打**敵人所在的島**＝射擊（子彈落地才結算）；
- 打**空島**＝傳送過去；
- 打**自己的島**＝開護盾；
- **全大寫**＝怒氣滿時放大招。

島名每用一次就換，所以每一發都要重新讀字。伺服器只在送出時判定一次。完整規則與數字見 [`docs/RULES.md`](docs/RULES.md)。

## 武器

開場前選一把，整場用同一把。數字是 Lv1 的傷害（攻擊力越高越痛），血量 1500。

| 武器 | 普攻 | 大招 | 怎麼拿 |
|---|---|---|---|
| 法杖 | 140，子彈最快 | 350 | 一開始就有 |
| 火杖 | 110，子彈慢；打到的島燒 1.5 秒 | 220，全場的島都燒 1.5 秒 | Lv5 自動解鎖 |
| 冰杖 | 100；打中疊一層冰，疊滿 3 層凍住 2 秒 | 200，直接凍住 2 秒 | 商店 500 金幣（Lv5） |
| 雷杖 | 100，送出 0.1 秒就打到 | 280，鎖定敵人，2 秒後落雷、僵直 0.8 秒 | 商店 500 金幣（Lv5） |
| 藤杖 | 100，子彈慢；落地的島長一層藤 | 100，另外往每座島各丟一顆種子 | 商店 700 金幣（Lv10） |

- **燒**：站在燒著的島上每秒受 60。
- **藤**：主人站著不動 1.5 秒，藤就醒來，每層每秒咬島上的敵人 6，咬到的一半回給主人；傳送、開盾、被凍住都會讓藤睡回去；島燒滿 1 秒會清掉藤。
- **碎冰**：打到被凍住的人，冰會碎掉、多 80 傷害。

## 快速開始（一鍵安裝）

在 macOS、Linux 或 Windows 的 WSL 終端機執行：

```bash
git clone https://github.com/YungEnHsieh/database-game.git
cd database-game
./scripts/setup.sh --start
```

完成後開 <http://localhost:5173>，按「開始」。7 秒內沒有其他玩家就會補一個機器人；同時開兩個分頁一起按開始，就是兩個玩家對打。

`scripts/setup.sh` 會依序：

1. 確認 Node 是 24 以上。不是的話，用 [nvm](https://github.com/nvm-sh/nvm) 安裝 Node 24（只裝在使用者目錄，不需要 sudo，也不會動到系統原本的 Node）；
2. 安裝套件（`npm ci`）；
3. 產生示範資料庫 `data/typewizard.sqlite`（約 1 分鐘，見下方「示範資料」）；
4. 加上 `--start` 時直接啟動伺服器（:8090）與前端（:5173），Ctrl+C 結束。

腳本可以重複執行，已完成的步驟會跳過。不加 `--start` 就只安裝，不啟動。

> **若腳本是用 nvm 裝的 Node 24**，原本開著的終端機還是舊版 Node。之後要自己下 `npm run …` 指令前，先執行
> `source ~/.nvm/nvm.sh && nvm use 24`，或開一個新的終端機。
> Node 版本不對時，`npm run dev` 等指令會直接提示這件事。版本過舊時伺服器無法啟動，畫面上會看到一連串 `[vite] http proxy error … ECONNREFUSED`。

### 環境需求

- **Node.js 24 以上**。資料庫用 Node 內建的 `node:sqlite`（SQLite 3），Node 22 以前沒有這個模組。**不需要另外安裝資料庫或任何服務。**
- macOS 或 Linux。Windows 請先安裝 [WSL](https://learn.microsoft.com/windows/wsl/install)，在 WSL 的 Ubuntu 終端機裡 clone 後執行（`npm run dev` 用到 POSIX shell 的語法）。
- `setup.sh` 需要 `curl`（或 `wget`）與 `git` 來安裝 nvm。
- 不需要 `.env`：沒有設定 OAuth 時只有訪客模式，遊戲、戰績與資料庫寫入都正常。

### 手動安裝

已經有 Node 24 的話，也可以不用腳本：

```bash
npm ci
npm run db:seed-demo   # 示範資料（可省略：資料庫會在第一次啟動時自動建立，內容是空的）
npm run dev            # 伺服器 :8090 + 前端 :5173（Vite 把 /ws 與 /api 轉給伺服器）
```

資料庫 `data/typewizard.sqlite` 在第一次啟動時自動建立，migration（`packages/server/src/db/migrations.ts`）會自動執行。

## 示範資料

```bash
npm run db:seed-demo            # 產生 data/typewizard.sqlite（約 1 分鐘；setup.sh 已經做過這步）；檔案已存在就停止
npm run db:seed-demo -- --force # 刪掉舊的資料庫重新產生
```

模擬兩週的營運：約 60 個帳號、1,400 場對局、商店購買、GM 系統信與領取、玩家回報與 GM 回覆、一次封鎖、造訪紀錄。所有寫入都走伺服器本身的程式：每場對局都由真的對局引擎跑完（雙方由機器人打字，其中一方或兩方標成玩家帳號），結算經由 `SqliteSink` 在同一個交易中寫入經驗值、金幣流水帳與評分，所以帳務一致性檢查會通過。亂數種子固定（`SEED=7`），每次產生的內容相同；`SEED`、`DAYS`、`PLAYERS` 可以調整。

產生後重新啟動 `npm run dev` 即可在網站上看到這些資料。執行結束時會印出 GM 帳號的 id 與一行 cookie：用 `ADMIN_USER_IDS=1 npm run dev` 啟動，在瀏覽器的 console 貼上那一行，就能以 GM 身分看信箱後台（GM 必須是 Google／Discord 登入的正式帳號，示範環境沒有 OAuth，所以用這個方式登入）。

## 重現報告中的查詢與實驗

先執行 `./scripts/setup.sh`（或 `npm run db:seed-demo`）產生示範資料，再：

| 指令 | 對應報告 | 內容 |
|---|---|---|
| `npm run report:sql` | 3.2、3.3、3.4.2、3.5 | 執行 `report/sql/` 底下所有 `.sql`（唯讀），印出結果表格 |
| `npm run report:sql -- report/sql/analysis` | 3.3 | 只跑資料分析的 6 個查詢（也可以指定單一 `.sql` 檔） |
| `npm run report:indexes` | 3.4 | 把資料庫複製後放大 50 倍，比較有／沒有索引時的查詢時間與 `EXPLAIN QUERY PLAN`（`DROP INDEX` 在交易中執行後 `ROLLBACK`；原資料庫只讀取） |
| `npm run report:race` | 3.6 | 兩條連線同時購買：`BEGIN`（DEFERRED）時第二筆失敗（`SQLITE_BUSY_SNAPSHOT`），`BEGIN IMMEDIATE` 時第二筆等待後正確回報餘額不足 |

`report/sql/` 的內容：

| 資料夾 | 檔案 |
|---|---|
| `analysis/` | 每日活躍玩家、各武器勝率與打字速度、打字速度隨場數的變化、造訪漏斗、真人對戰比例、金幣經濟 |
| `features/` | 戰績頁（各武器表現、最近 40 場；`:user` 預設帶入對局最多的帳號，可用 `--user N` 指定）、GM 信箱列表、GM 稽核紀錄 |
| `checks/` | 經驗值與金幣的一致性檢查（應回傳 0 列） |

示範資料是模擬的，查詢結果的數字和報告（正式站的資料）不同；索引實驗的倍數也取決於電腦。

### 報告中寫入類 SQL 在程式中的位置

| 功能（報告 3.2） | 程式 |
|---|---|
| 建立訪客帳號與 session | `packages/server/src/auth/users.ts`（`createGuest`）、`auth/session.ts`（`create`） |
| 對局結算（單一交易） | `packages/server/src/db/store.ts`（`SqliteSink.write`、`insertMatch`、`inTransaction`） |
| 購買物品 | `packages/server/src/db/shop.ts`（`buy`） |
| 領取信件附件、GM 回覆／封鎖／系統信 | `packages/server/src/db/mail.ts`（`claim`、`reply`、`ban`、`broadcast`） |
| 設定公開名稱 | `packages/server/src/auth/users.ts`（`setHandle`） |
| 定期清理 | `auth/session.ts`（`cleanup`）、`auth/audit.ts`（`purgeIps`）、`db/mail.ts`（`cleanup`）、`db/visits.ts`（`purge`） |
| 資料表與索引的定義 | `packages/server/src/db/migrations.ts`（只新增、不修改已發布的 migration） |

## 專案結構

npm workspaces 的 monorepo：

| 目錄 | 內容 |
|---|---|
| `packages/shared` | 前後端共用：通訊協定、遊戲規則常數、事件格式、指標計算 |
| `packages/server` | Node.js 伺服器（`node:http` + WebSocket）：對局引擎、配對、機器人、帳號、資料庫（`src/db/`） |
| `packages/client` | 前端（PixiJS + Preact + Vite）：對局畫面、大廳、戰績、商店、信箱、GM 後台 |
| `packages/analytics` | 分析與報表（只讀資料庫檔） |
| `data/words/` | 單字表（來源與授權見 `data/words/SOURCES.md`） |
| `report/` | 報告的 SQL 與實驗腳本 |

## 其他指令

| 指令 | 用途 |
|---|---|
| `npm test` | 無頭模擬測試：配對、規則、對局不變量、帳號與資料庫（`:memory:` 資料庫，不碰 `data/`；在 Raspberry Pi 上約 4 分鐘） |
| `npm run typecheck` | 四個 package 的型別檢查 |
| `npm run build && npm start` | 本機跑正式版：伺服器同時提供靜態檔、`/api` 與 `/ws`（:8090） |
| `MATCH_DB=0 npm run dev` | 不寫資料庫 |
| `PORT=xxxx SERVER_PORT=xxxx npm run dev` | 換埠 |

完整的遊戲規則與數字見 [`docs/RULES.md`](docs/RULES.md)。

## 素材與授權

- 圖：`packages/client/public/assets/sprites/`（Kenney、DevWizard、Sogomn、XenosNS、Reactorcore 的 CC0 素材，另有自製件與專案擁有者提供的手繪件）。
- 字體：Nunito（SIL OFL 1.1，授權全文 `packages/client/public/assets/fonts/Nunito-OFL.txt`）；英文介面標題用 Alegreya Medium（SIL OFL 1.1，`packages/client/public/assets/fonts/Alegreya-OFL.txt`）。
- 音樂：大廳 Town Theme RPG（cynicmusic，CC0）；對局三首 CC BY 4.0——Adventures in Adventureland、Thatched Villagers（Kevin MacLeod，incompetech.com）、Little Epic Journey（Alexandr Zhelanov）。音效全部 CC0。
- 每個檔案的來源、作者、授權記在 `packages/client/public/assets/CREDITS-art.md` 與 `CREDITS-audio.md`。

