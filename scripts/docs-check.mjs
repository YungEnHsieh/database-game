#!/usr/bin/env node
// docs/SPEC-docs-cleanup.md: the number tables of docs/RULES.md are generated from packages/shared/src and live between
// `<!-- generated:NAME -->` and `<!-- /generated:NAME -->`. `npm run docs:check` fails when a block is stale,
// `npm run docs:gen` rewrites every block. Tables only, never prose. Run through tsx (`node --import tsx`) so the TS
// sources load without a build. docs/SPEC-pve-launch.md §4: the `dungeon*` blocks (the 副本 chapter) come from
// packages/shared/src/dungeon.ts the same way; a constant, a monster field or a staff effect the tables do not know yet
// makes the script throw, so a new one cannot go undocumented.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from '../packages/shared/src/constants.ts';
import { WEAPONS, WEAPON_IDS } from '../packages/shared/src/weapons.ts';
import { LEVEL_CAP, LEVEL_XP, attackFor, hpMaxFor } from '../packages/shared/src/progression.ts';
import { SHOP_BY_ID, WEAPON_UNLOCK } from '../packages/shared/src/cosmetics.ts';
import * as TR from '../packages/shared/src/trophies.ts';
import * as D from '../packages/shared/src/dungeon.ts';
import { scaledDamage } from '../packages/shared/src/rules.ts';

const FILE = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'docs', 'RULES.md');
const NAMES = { wand: '法杖', fire: '火杖', frost: '冰杖', thunder: '雷杖', vine: '藤杖' };
const sec = (ms) => `${ms / 1000} 秒`;
const row = (cells) => `| ${cells.join(' | ')} |`;
const table = (head, rows) => [row(head), row(head.map(() => '---')), ...rows.map(row)].join('\n');

function weapons() {
  const get = (g) => !g ? '起手就有' : 'level' in g ? `Lv${g.level} 自動解鎖` : ((i) => i.unlisted ? '已下架（擁有者照用）' : i.price ? `商店 ${i.price} 金幣（Lv${i.level} 起）` : `不賣金幣（Lv${i.level} 起）`)(SHOP_BY_ID[g.item]);
  return table(['武器', '威力', '子彈', '命中效果', '大招威力', '大招效果', '取得'], WEAPON_IDS.map((id) => {
    const w = WEAPONS[id];
    const hit = [w.onHit.scorchMs && `落點焦土 ${sec(w.onHit.scorchMs)}`, w.onHit.frostStack && '+1 層寒冰', w.onHit.vine && '落島長一層藤'];
    const u = w.ult;
    const ult = [
      u.scorchMs && `${u.scorchAll ? '火環燒全場' : '落點焦土'} ${sec(u.scorchMs)}`,
      u.freezeMs && `凍結 ${sec(u.freezeMs)}`,
      u.stunMs && `僵直 ${sec(u.stunMs)}`,
      u.markMs && `鎖定敵人，${sec(u.markMs)}後落下`,
      u.seedAll && '另外每座島一顆種子',
    ];
    const list = (xs) => xs.filter(Boolean).join('、') || '—';
    return [`${NAMES[id] ?? id} \`${id}\``, w.power, w.castMs ? `送出 ${sec(w.castMs)}後到（不看距離）` : `速度 ×${w.speedMul}`, list(hit), u.power ?? w.power, list(ult), get(WEAPON_UNLOCK[id])];
  }));
}

// [constant, label, unit]: 'ms' prints seconds, '' the plain value.
const RULES = [
  ['TICK_MS', '伺服器 tick', 'ms'], ['SHOT_BASE_MS', '子彈飛行基本時間', 'ms'], ['SHOT_SPEED', '子彈飛行速度（距離單位／ms，再除以武器速度）', ''],
  ['TELEPORT_DELAY_MS', '傳送詠唱', 'ms'], ['TELEPORT_CHANNEL_PER_STACK_MS', '每層寒冰加長詠唱', 'ms'], ['INTENT_LOCK_MS', '意圖鎖定', 'ms'],
  ['NAME_GRACE_MS', '舊島名寬限', 'ms'], ['INPUT_MAX_LEN', '輸入匡上限（字母）', ''], ['NAME_MIN_LEN', '島名最短', ''], ['NAME_MAX_LEN', '島名最長', ''],
  ['SHIELD_MS', '護盾最長', 'ms'], ['SHIELD_CD_MS', '護盾冷卻（從開盾起算）', 'ms'], ['SHIELD_BREAK_INVULN_MS', '破盾後無敵', 'ms'],
  ['RAGE_MAX', '怒氣上限', ''], ['RAGE_HIT_DEALT', '普攻命中', ''], ['RAGE_DODGE', '反應式閃避', ''], ['RAGE_BLOCKED', '護盾擋下普攻', ''],
  ['RAGE_ULT_BLOCKED', '護盾擋下大招', ''], ['RAGE_MISS', '打錯（扣）', ''],
  ['FROST_STACKS_TO_FREEZE', '幾層寒冰凍結', ''], ['FROST_STACK_FREEZE_MS', '層數凍結時間', 'ms'],
  ['FROST_STACK_DECAY_MS', '寒冰衰減（每層）', 'ms'], ['FROST_THAW_SHATTER_DMG', '擊碎冰塊威力', ''], ['SCORCH_DPS', '焦土每秒威力', ''],
  ['SCORCH_WAVE_SPEED', '火環擴散（距離單位／秒）', ''], ['VINE_DPS_PER_LAYER', '藤每層每秒威力', ''], ['VINE_WAKE_MS', '藤醒（站穩）', 'ms'],
  ['VINE_LIFESTEAL', '藤吸血比例', ''], ['VINE_BURN_CLEAR_MS', '燒多久清掉藤', 'ms'], ['PLAYER_MAX_HP', 'Lv1 HP 上限', ''], ['ATTACK_BASE', 'Lv1 攻擊', ''],
  ['KILL_SCORE', '擊殺分數', ''], ['RESPAWN_MS', '重生（混戰）', 'ms'], ['SPAWN_SHIELD_MS', '重生護盾（混戰）', 'ms'],
  ['MATCH_RATING_GAP', '配對 rating 差上限（放寬前）', ''], ['MATCH_RATING_GAP_MAX', '公開對決 rating 差上限（放寬後）', ''], ['MATCH_LEVEL_RELAX_MS', '配對放寬', 'ms'], ['NEWCOMER_MATCHES', '新帳號一律立刻補位的公開對決場數', ''], ['MATCH_INTRO_MS', '配對成功畫面至少', 'ms'],
  ['BO3_WINS', '排位系列賽先贏幾局', ''], ['BO3_GAMES', '排位系列賽最多幾局', ''], ['BO3_PICK_MS', '排位每局選武器', 'ms'], ['BO3_GAP_MS', '排位局結果顯示', 'ms'], ['BO3_SWEEP', '直落二的段位分倍數', ''], ['BO3_SWEEP_BONUS', '直落二贏家多拿的 XP 與魔力碎片比例', ''],
  ['READY_TIMEOUT_MS', '等載入最多', 'ms'], ['COUNTDOWN_GO_MS', '倒數最後的 GO', 'ms'], ['RESULTS_MS', '結算後關房', 'ms'],
  ['ROOM_MEMBERS_MAX', '私人房真人上限（戰鬥席＋觀戰席）', ''],
  ['WORD_LISTS_MAX', '每帳號存的單字表上限', ''], ['WORD_LIST_NAME_MAX', '單字表名稱最長（字元）', ''], ['WORD_LIST_CODE_LEN', '單字表分享碼長度', ''],
];

function rules() {
  const consts = table(['常數', '意思', '值'], RULES.map(([k, label, unit]) => {
    if (!(k in C)) throw new Error(`docs-check: constants.ts has no ${k}`);
    return [`\`${k}\``, label, unit === 'ms' ? sec(C[k]) : C[k]];
  }));
  const modes = table(['模式', '人數', '島數', '時長', '倒數', '補機器人', '重生', '倒數中可加入'], Object.entries(C.MODES).map(([m, c]) => [
    `\`${m}\``, c.minPlayers === c.maxPlayers ? c.maxPlayers : `${c.minPlayers}–${c.maxPlayers}`, c.islands, sec(c.durationMs), sec(c.countdownMs), `排隊 ${sec(c.botFillAfterMs)}`, c.respawn ? '是' : '否', c.lateJoin ? '是' : '否',
  ]));
  return `${consts}\n\n${modes}`;
}

function levels() {
  const start = [0];
  for (const n of LEVEL_XP) start.push(start.at(-1) + n);
  const ls = [1, 2, 5, 10, 15, 20, 25, 30, LEVEL_CAP];
  return table(['等級', ...ls], [['累計 XP', ...ls.map((l) => start[l - 1])], ['HP 上限', ...ls.map(hpMaxFor)], ['攻擊', ...ls.map(attackFor)]]);
}

// docs/SPEC-trophies.md: the ranks, their fill-bot ease and levels, the trophy constants and the rating → target table
const ARENA_NAMES = { apprentice: '學徒', novice: '見習法師', mage: '法師', runecaster: '資深法師', elementalist: '高階法師', arcanist: '導師', archmage: '大法師', legend: '傳說巫師' };
function trophies() {
  // docs/SPEC-rank-divisions.md: each rank's divisions, trophies, the speed table (a player settling there) and the ranked bot
  const last = TR.ARENA_IDS.length;
  const wpm = (v) => `${Math.round(v * 10) / 10}`;
  const arenas = table(['段位', '名稱', '小段', '段位分', '停在這段的玩家速度', '排位機器人速度', '保底', '一般賽機器人讓分', '補位機器人等級'], TR.ARENA_IDS.map((id, i) => [
    i + 1, `${ARENA_NAMES[id]} \`${id}\``, i + 1 < last ? `${TR.roman(TR.ARENA_DIVISIONS[i])}–I` : '不分小段', i + 1 < last ? `${TR.ARENA_GATES[i]} – ${TR.ARENA_GATES[i + 1] - 1}` : `${TR.ARENA_GATES[i]} 起`,
    i + 1 < last ? `${wpm(TR.RANK_SPEED[i])} → ${wpm(TR.RANK_SPEED[i + 1])}` : `${wpm(TR.RANK_SPEED[i])} 起`, i + 1 < last ? `${wpm(TR.rankBotWpm(TR.ARENA_GATES[i]))} → ${wpm(TR.rankBotWpm(TR.ARENA_GATES[i + 1]))}` : `${wpm(TR.rankBotWpm(TR.ARENA_GATES[i]))} 起`,
    i < TR.ARENA_FLOORED ? '是' : '0 分保護一次', TR.ARENA_EASE[i], `Lv${TR.ARENA_BOT_LEVELS[i][0]}–${TR.ARENA_BOT_LEVELS[i][1]}`,
  ]));
  const consts = table(['常數', '意思', '值'], [
    ['TROPHY_BASE', '每個系列賽基本加減', TR.TROPHY_BASE], ['TROPHY_MIN', '每次最少', TR.TROPHY_MIN], ['TROPHY_MAX', '每次最多', TR.TROPHY_MAX],
    ['TROPHY_DIFF_DIV', '（對手段位分 − 自己）÷ 這個 = 加減的調整', TR.TROPHY_DIFF_DIV], ['DIVISION_WIDTH', '每小段幾分', TR.DIVISION_WIDTH],
    ['RANK_SPEED_STEP', '法師以上每小段玩家速度 +幾 WPM（傳說巫師以上照樣；學徒 4、見習法師 3）', TR.RANK_SPEED_STEP], ['RANK_HUMAN_GAP', '同速的真人 Glicko 比機器人低多少（換算排位機器人速度）', TR.RANK_HUMAN_GAP],
    ['RANK_BOT_WPM_MAX', '排位機器人最快', TR.RANK_BOT_WPM_MAX], ['ARENA_FLOORED', '保底到第幾段', TR.ARENA_FLOORED], ['RANKED_MIN_WEAPONS', '排位賽要幾把武器', TR.RANKED_MIN_WEAPONS], ['RANKED_TROPHY_GAP', '排位賽真人段位分差上限', TR.RANKED_TROPHY_GAP],
  ].map(([k, l, v]) => [`\`${k}\``, l, v]));
  return `${arenas}\n\n${consts}`;
}

// docs/SPEC-game-guide.md §1.4: the guide bot of game-guide matches 1 and 2 — one column each
function guide() {
  const range = ([a, b], f = (v) => v) => `${f(a)}–${f(b)}`;
  const pct = (v) => `${Math.round(v * 100)}%`;
  const both = (k, f = (v) => v) => C[k].map(f);
  return table(['常數', '意思', '第 1 場', '第 2 場'], [
    ['GUIDE_BOT_ATTACK', '機器人的攻擊值', ...both('GUIDE_BOT_ATTACK')],
    ['GUIDE_FLIGHT_MS', '它的子彈固定飛行時間（不看距離）', ...both('GUIDE_FLIGHT_MS', sec)],
    ['GUIDE_KEY_MS', '每個鍵的間隔', ...both('GUIDE_KEY_MS', sec)],
    ['GUIDE_HOLD_MS', '打完島名到送出', ...both('GUIDE_HOLD_MS', sec)],
    ['GUIDE_GAP_MS', '一發落地到下一次開始打字（均勻）', ...both('GUIDE_GAP_MS', (r) => `${range(r, (v) => v / 1000)} 秒`)],
    ['GUIDE_FIRST_SHOT_MS', '開場後最晚開始打第一發', ...both('GUIDE_FIRST_SHOT_MS', sec)],
    ['GUIDE_MOVE_EVERY', '每射幾發換一次島（隨機）', ...both('GUIDE_MOVE_EVERY', (r) => range(r))],
    ['GUIDE_DODGE_CHANCE', '玩家的普攻射向它時試著躲的機率', ...both('GUIDE_DODGE_CHANCE', pct)],
    ['GUIDE_DODGE_KEY_MS', '躲的時候每個鍵的間隔', ...both('GUIDE_DODGE_KEY_MS', (v) => (v === null ? '—' : sec(v)))],
  ].map(([k, ...rest]) => [`\`${k}\``, ...rest]));
}

// ---------- docs/SPEC-pve-launch.md §4: the 副本 chapter's tables (packages/shared/src/dungeon.ts) ----------

const MONSTER_NAMES = { mossling: '苔靈', stump: '樹樁獸', bloom: '孢子花', stag: '大角鹿' };
const STAGE_NAMES = { 'woods-1': '林緣', 'woods-2': '孢子窪', 'woods-3': '鹿徑' };
const CHAPTER_NAMES = { woods: '低語森林' };
const SIDES = { top: '上', right: '右', bottom: '下', left: '左' };
const pct = (v) => `${Math.round(v * 1000) / 10}%`;
const num = (v, d = 2) => `${Math.round(v * 10 ** d) / 10 ** d}`;
const named = (map, id, what) => {
  if (!(id in map)) throw new Error(`docs-check: no name for ${what} ${id}`);
  return `${map[id]} \`${id}\``;
};
const STAGE_IDS = Object.keys(D.STAGES);
const KINDS = Object.keys(D.MONSTERS);
/** 「第 n 關 名稱 `id`」: n is the stage's place in its chapter (the unlock order). */
function stageLabel(id) {
  for (const [ch, c] of Object.entries(D.CHAPTERS)) {
    const i = c.nodes.findIndex((n) => n.stage === id);
    if (i >= 0) return `${CHAPTER_NAMES[ch] ?? ch} 第 ${i + 1} 關 ${named(STAGE_NAMES, id, 'stage')}`;
  }
  throw new Error(`docs-check: stage ${id} is on no chapter's map`);
}

// [key, label, format]; every key of DUNGEON is either here or in DUNGEON_SKIP
const DUNGEON_ROWS = [
  ['COUNTDOWN_MS', '進關後的倒數', sec], ['CIRCLE_R', '法陣半徑（怪的身體進不來）', String],
  ['RES_HIT', '共鳴：普攻命中一隻怪', String], ['RES_BLOCK', '共鳴：護盾擋下一擊（只有打破護盾的那一下）', String],
  ['RES_PER_HP_LOST', '共鳴：每失去 1 點 HP', (v) => num(v, 4)],
  ['HEAL_PER_WAVE', '每清完一波回復（HP 上限的比例）', pct],
  ['SCORCH_R', '火杖普攻的焦土半徑', String], ['ULT_SCORCH_R', '火杖大招的焦土半徑', String],
  ['FROST_SLOW_PER_STACK', '每層寒冰讓怪走路變慢（牠原本速度的比例）', pct],
  ['VINE_R', '一片藤的半徑', String], ['VINE_PATCH_MS', '一片藤留多久（從種子落地起）', sec], ['VINE_ULT_SEEDS', '藤杖大招最多幾顆種子（一隻怪一顆）', String],
  ['SPAWN_MIN_DIST', '怪進場的位置離巫師的法陣至少', String], ['MONSTER_SPACE', '站定的怪彼此身體之間至少留', String],
  ['MONSTER_CAP', '場上最多幾隻怪（滿了，還沒進場的先等）', String],
  ['OFFLINE_ABANDON_MS', '沒有任何連線多久算放棄', sec],
];
const DUNGEON_SKIP = ['TICK_SYNC_MS'];
// the match's constants a dungeon run reads as they are: [key, what it is in the dungeon, unit as RULES]
const DUNGEON_SHARED = [
  ['TELEPORT_DELAY_MS', '傳送詠唱', 'ms'], ['SHIELD_MS', '護盾最長', 'ms'], ['SHIELD_CD_MS', '護盾冷卻（從開盾起算）', 'ms'], ['SHIELD_BREAK_INVULN_MS', '破盾後無敵', 'ms'],
  ['RAGE_MAX', '共鳴上限（滿了才能放大招）', ''], ['RAGE_MISS', '打錯扣的共鳴（不低於 0，滿的時候不扣）', ''], ['NAME_GRACE_MS', '舊名字寬限', 'ms'],
  ['SHOT_BASE_MS', '光彈飛行基本時間', 'ms'], ['SHOT_SPEED', '光彈飛行速度（距離單位／ms，再除以武器速度）', ''],
  ['SCORCH_DPS', '焦土每秒威力', ''], ['FROST_STACKS_TO_FREEZE', '幾層寒冰凍結', ''], ['FROST_STACK_FREEZE_MS', '層數凍結時間', 'ms'],
  ['FROST_STACK_DECAY_MS', '寒冰衰減（每層）', 'ms'], ['FROST_THAW_SHATTER_DMG', '擊碎冰塊威力', ''],
  ['VINE_DPS_PER_LAYER', '每片藤每秒威力', ''], ['VINE_LIFESTEAL', '藤吸血比例', ''], ['VINE_WAKE_MS', '藤醒（站穩）', 'ms'],
];

function dungeon() {
  const known = new Set([...DUNGEON_ROWS.map(([k]) => k), ...DUNGEON_SKIP]);
  for (const k of Object.keys(D.DUNGEON)) if (!known.has(k)) throw new Error(`docs-check: DUNGEON.${k} is in no table (add it to DUNGEON_ROWS or DUNGEON_SKIP)`);
  const own = table(['常數（`DUNGEON`）', '意思', '值'], DUNGEON_ROWS.map(([k, label, f]) => {
    if (!(k in D.DUNGEON)) throw new Error(`docs-check: dungeon.ts DUNGEON has no ${k}`);
    return [`\`${k}\``, label, f(D.DUNGEON[k])];
  }));
  const shared = table(['對戰的常數（副本照用）', '在副本裡的意思', '值'], DUNGEON_SHARED.map(([k, label, unit]) => {
    if (!(k in C)) throw new Error(`docs-check: constants.ts has no ${k}`);
    return [`\`${k}\``, label, unit === 'ms' ? sec(C[k]) : C[k]];
  }));
  return `${own}\n\n${shared}`;
}

// The five staffs on the ground map (DungeonRoom `launch` / `arrive`): the match's WEAPONS numbers, the dungeon's radii
function dungeonStaffs() {
  const list = (xs) => xs.filter(Boolean).join('、') || '—';
  const known = (o, keys, what) => {
    for (const k of Object.keys(o)) if (!keys.includes(k)) throw new Error(`docs-check: ${what}.${k} is not described in the dungeon's staff table`);
  };
  const staffs = table(['法杖', '普攻威力', '光彈', '普攻落地', '大招威力', '大招'], D.DUNGEON_WEAPONS.map((id) => {
    const w = WEAPONS[id];
    const u = w.ult;
    known(w.onHit, ['scorchMs', 'frostStack', 'vine'], `WEAPONS.${id}.onHit`);
    known(u, ['target', 'power', 'scorchMs', 'scorchAll', 'freezeMs', 'stunMs', 'markMs', 'seedAll'], `WEAPONS.${id}.ult`);
    const hit = [
      w.onHit.scorchMs && `落點半徑 ${D.DUNGEON.SCORCH_R} 的焦土 ${sec(w.onHit.scorchMs)}`,
      w.onHit.frostStack && `+1 層寒冰（每層走路慢 ${pct(D.DUNGEON.FROST_SLOW_PER_STACK)}）`,
      w.onHit.vine && `落點長一片半徑 ${D.DUNGEON.VINE_R} 的藤，留 ${sec(D.DUNGEON.VINE_PATCH_MS)}`,
    ];
    const ult = [
      u.scorchMs && `落點半徑 ${D.DUNGEON.ULT_SCORCH_R} 的焦土 ${sec(u.scorchMs)}`,
      u.freezeMs && `凍結 ${sec(u.freezeMs)}`,
      u.markMs && `鎖定一隻怪，${sec(u.markMs)}後落在牠身上`,
      u.stunMs && `僵直 ${sec(u.stunMs)}`,
      w.onHit.vine && `最多 ${D.DUNGEON.VINE_ULT_SEEDS} 顆普通種子，一隻怪一顆`,
    ];
    // DungeonRoom.launch: every seed of the vine ultimate is an ordinary seed (the staff's power, not ult.power)
    const ultPower = w.onHit.vine ? `${w.power}（每顆）` : (u.power ?? w.power);
    return [`${NAMES[id] ?? id} \`${id}\``, w.power, w.castMs ? `送出 ${sec(w.castMs)}後到（不看距離）` : `速度 ×${w.speedMul}`, list(hit), ultPower, list(ult)];
  }));
  const hits = table(['幾發普攻打倒（Lv1，只算光彈本身）', ...KINDS.map((k) => named(MONSTER_NAMES, k, 'monster'))], D.DUNGEON_WEAPONS.map((id) => [
    NAMES[id] ?? id, ...KINDS.map((k) => Math.ceil(D.MONSTERS[k].hp / scaledDamage(WEAPONS[id].power, C.ATTACK_BASE))),
  ]));
  return `${staffs}\n\n${hits}`;
}

// MonsterDef, one column a kind. Every field of a monster (and of each of its attacks) has a row here, or the script throws.
const MONSTER_BASE = [
  ['hp', '血量', String], ['speed', '走路速度（距離單位／秒）', String], ['radius', '身體半徑', String],
  ['nameLen', '名字的字母數', ([a, b]) => (a === b ? `${a}` : `${a}–${b}`)],
];
const MONSTER_ATTACKS = {
  melee: ['近戰（站在巫師的法陣邊）', [['dmg', '傷害', String], ['windupMs', '預備（舉手到打下來）', sec], ['restMs', '休息（打完到下一次預備）', sec]]],
  summon: ['召喚', [
    ['kind', '召出來的怪', (k) => named(MONSTER_NAMES, k, 'monster')], ['count', '一次幾隻', String], ['maxAlive', '牠召的怪同時最多活著幾隻', String],
    ['firstMs', '進場後最早', sec], ['everyMs', '一次召喚結束（或被打斷）到下一次最早', sec], ['telegraphMs', '預備（站著不動）', sec],
  ]],
  shot: ['孢子（遠程）', [
    ['range', '射程（牠的中心到巫師法陣的中心）', String], ['dmg', '傷害', String], ['telegraphMs', '預告（法陣被標記到孢子落地）', sec],
    ['cooldownMs', '冷卻（這次施放到下次施放）', sec], ['firstMs', '每次紮根後最早', sec], ['uprootMs', '拔根（站著不動）', sec],
  ]],
  charge: ['衝撞', [
    ['trigger', '觸發距離（牠的中心到巫師法陣的中心）', String], ['length', '衝刺的長度', String], ['dmg', '傷害', String],
    ['telegraphMs', '預告（地上的線出現到開始衝）', sec], ['speed', '衝刺速度（距離單位／秒）', String], ['windedMs', '衝完喘氣（站著不動）', sec],
  ]],
};

function dungeonMonsters() {
  const top = new Set(['kind', ...MONSTER_BASE.map(([k]) => k), ...Object.keys(MONSTER_ATTACKS)]);
  for (const k of KINDS) {
    const def = D.MONSTERS[k];
    for (const f of Object.keys(def)) if (!top.has(f)) throw new Error(`docs-check: MONSTERS.${k}.${f} has no row in the monsters table`);
    for (const [a, [, fields]] of Object.entries(MONSTER_ATTACKS)) {
      if (!def[a]) continue;
      const has = fields.map(([f]) => f);
      for (const f of Object.keys(def[a])) if (!has.includes(f)) throw new Error(`docs-check: MONSTERS.${k}.${a}.${f} has no row in the monsters table`);
      for (const f of has) if (!(f in def[a])) throw new Error(`docs-check: MONSTERS.${k}.${a} has no ${f}`);
    }
  }
  const rows = MONSTER_BASE.map(([f, label, fmt]) => [label, ...KINDS.map((k) => fmt(D.MONSTERS[k][f]))]);
  for (const [a, [title, fields]] of Object.entries(MONSTER_ATTACKS)) {
    for (const [f, label, fmt] of fields) rows.push([`${title}：${label}`, ...KINDS.map((k) => (D.MONSTERS[k][a] ? fmt(D.MONSTERS[k][a][f]) : '—'))]);
  }
  return table(['', ...KINDS.map((k) => named(MONSTER_NAMES, k, 'monster'))], rows);
}

function dungeonStages() {
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const summary = table(['關卡', '法陣', '法陣間距（最近–最遠）', '法陣名字的字母數', '波數', '進場的怪（不含召喚的）', '關底', '淨化文'], STAGE_IDS.map((id) => {
    const s = D.STAGES[id];
    const ds = s.circles.flatMap((a, i) => s.circles.slice(i + 1).map((b) => Math.round(dist(a, b))));
    const total = s.waves.reduce((n, w) => n + w.spawns.length, 0);
    return [
      stageLabel(id), `${s.circles.length} 座`, `${Math.min(...ds)}–${Math.max(...ds)}`, `${s.circleNameLen[0]}–${s.circleNameLen[1]}`, s.waves.length, `${total} 隻`,
      s.boss === undefined ? '沒有' : named(MONSTER_NAMES, s.boss, 'monster'), `${s.inscription.join(' ')}（${s.inscription.length} 個字）`,
    ];
  }));
  const waves = STAGE_IDS.map((id) => {
    const s = D.STAGES[id];
    const kinds = KINDS.filter((k) => s.waves.some((w) => w.spawns.some((sp) => sp.kind === k)));
    const rows = s.waves.map((w, i) => {
      const cells = kinds.map((k) => {
        const mine = w.spawns.filter((sp) => sp.kind === k);
        if (!mine.length) return '—';
        const sides = [...new Set(mine.map((sp) => sp.side))];
        return `${mine.length} 隻：${sides.map((side) => `${SIDES[side]} ${mine.filter((sp) => sp.side === side).map((sp) => sp.atMs / 1000).join('、')}`).join('；')}`;
      });
      const last = i === s.waves.length - 1;
      return [`${i + 1}${s.bossWave === i ? '（關底）' : ''}`, ...cells, `${w.spawns.length} 隻`, last ? '—（最後一波）' : sec(w.limitMs)];
    });
    return `**${stageLabel(id)}**（每格：幾隻：從畫面哪一邊、這一波開始後第幾秒進場）\n\n${table(['波', ...kinds.map((k) => MONSTER_NAMES[k]), '合計', '最晚多久後開下一波'], rows)}`;
  });
  return [summary, ...waves].join('\n\n');
}

// docs/SPEC-pve-flawless.md §2: every key of DUNGEON_FLAWLESS has a place in the rewards block
const FLAWLESS_KEYS = ['firstCoins', 'frames'];
function dungeonRewards() {
  const F = D.DUNGEON_FLAWLESS;
  for (const k of Object.keys(F)) if (!FLAWLESS_KEYS.includes(k)) throw new Error(`docs-check: DUNGEON_FLAWLESS.${k} is in no table (add it to dungeonRewards)`);
  const stages = table(['關卡', '首次通關 XP', '首次通關金幣', '重複通關 XP', '＝ 每波 × 波數 ＋ 通關加成', '重複通關金幣', '失敗：每清完一波的 XP', '放棄／中止', '第一次無傷通關的金幣'], STAGE_IDS.map((id) => {
    const r = D.DUNGEON_REWARDS[id];
    if (!r) throw new Error(`docs-check: DUNGEON_REWARDS has no ${id}`);
    const n = D.STAGES[id].waves.length;
    const { perWave, clear } = D.xpSplit(r.repeatXp, n);
    return [stageLabel(id), r.firstXp, r.firstCoins, r.repeatXp, `${perWave} × ${n} ＋ ${clear}`, r.repeatCoins, perWave, 0, `＋${F.firstCoins}`];
  }));
  const frames = table(['章', '每一關都無傷通關過的頭像框（`DUNGEON_FLAWLESS.frames`）', '這一章現在的關卡'], Object.entries(F.frames).map(([chapter, frame]) => {
    if (!(chapter in D.CHAPTERS)) throw new Error(`docs-check: DUNGEON_FLAWLESS.frames names no chapter ${chapter}`);
    const ids = D.CHAPTERS[chapter].nodes.flatMap((n) => (n.stage ? [n.stage] : []));
    return [`\`${chapter}\``, `\`${frame}\``, ids.map((id) => `\`${id}\``).join('、')];
  }));
  return `${stages}\n\n${frames}`;
}

const OUTCOME_NAMES = { shot: '射擊', teleport: '傳送', shield: '護盾', ult: '大招' };
function dungeonGrimoire() {
  return table(['常數', '意思', '值'], [
    ['GRIMOIRE_LEN', '魔導書收的字的字母數（標準表裡這個長度的字；所有怪與法陣名字長度的聯集）', `${D.GRIMOIRE_LEN[0]}–${D.GRIMOIRE_LEN[1]}`],
    ['GRIMOIRE_FULL', '一個字打對幾次算練滿（熟練度的上限）', D.GRIMOIRE_FULL],
    ['GRIMOIRE_OUTCOMES', '哪幾種成功的送出算打對一次', D.GRIMOIRE_OUTCOMES.map((o) => OUTCOME_NAMES[o] ?? o).join('、')],
  ].map(([k, l, v]) => [`\`${k}\``, l, v]));
}

const VIEW_ROWS = [
  ['TILT', '地面的傾斜（畫面 y ＝ 地面 y × 這個；sin 35°）', String], ['MARGIN', '法陣外框四邊至少再看到多少地面', String],
  ['TOP_BAND', '畫面上緣留給高的怪與名牌（畫面單位）', String], ['NEAR_PAD', '畫面下緣留白（畫面單位）', String],
  ['SPAWN_OUT', '怪在畫面邊緣外多遠進場（再加牠的身體半徑）', String], ['SPAWN_SPREAD', '進場線兩端各超出法陣外框多遠', String],
];
function dungeonView() {
  for (const k of Object.keys(D.DUNGEON_VIEW)) if (!VIEW_ROWS.some(([r]) => r === k)) throw new Error(`docs-check: DUNGEON_VIEW.${k} has no row in the camera table`);
  const consts = table(['常數（`DUNGEON_VIEW`）', '意思', '值'], VIEW_ROWS.map(([k, label, f]) => [`\`${k}\``, label, f(D.DUNGEON_VIEW[k])]));
  const frames = table(['關卡', '場地（寬 × 深）', '畫面看到的地面（寬 × 深）', '比例（畫面單位／距離單位）'], STAGE_IDS.map((id) => {
    const s = D.STAGES[id];
    if (!D.fieldHoldsFrame(s)) throw new Error(`docs-check: stage ${id}'s field does not hold the camera's frame`);
    const f = D.dungeonFrame(s.circles);
    return [stageLabel(id), `${s.field.w} × ${s.field.h}`, `${Math.round(f.x1 - f.x0)} × ${Math.round(f.y1 - f.y0)}`, num(f.scale, 4)];
  }));
  return `${consts}\n\n${frames}`;
}

const BLOCKS = {
  weapons, rules, levels, trophies, guide,
  dungeon, 'dungeon-staffs': dungeonStaffs, 'dungeon-monsters': dungeonMonsters, 'dungeon-stages': dungeonStages,
  'dungeon-rewards': dungeonRewards, 'dungeon-grimoire': dungeonGrimoire, 'dungeon-view': dungeonView,
};
const write = process.argv.includes('--write');
let text = readFileSync(FILE, 'utf8');
let stale = 0;
for (const [name, gen] of Object.entries(BLOCKS)) {
  const re = new RegExp(`(<!-- generated:${name} -->\\n)([\\s\\S]*?)(<!-- /generated:${name} -->)`);
  const m = text.match(re);
  if (!m) throw new Error(`docs-check: docs/RULES.md has no <!-- generated:${name} --> … <!-- /generated:${name} --> block`);
  const want = `${gen()}\n`;
  if (m[2] === want) continue;
  stale++;
  if (write) text = text.replace(re, (_, a, _b, z) => a + want + z);
  else {
    const [w, h] = [want.split('\n'), m[2].split('\n')];
    let i = w.findIndex((l, j) => l !== h[j]);
    if (i < 0) i = w.length;
    console.error(`docs:check — block "${name}" is stale; first difference:\n  expected: ${w[i] ?? '(nothing)'}\n  found:    ${h[i] ?? '(nothing)'}`);
  }
}
if (write) {
  writeFileSync(FILE, text);
  console.log(`docs:gen — ${stale} block(s) rewritten in docs/RULES.md`);
} else if (stale) {
  console.error('Run `npm run docs:gen` to rewrite the generated tables in docs/RULES.md.');
  process.exit(1);
} else console.log('docs:check ok — the generated tables in docs/RULES.md match packages/shared/src');
