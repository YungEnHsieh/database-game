/**
 * v2.33 interface text, Traditional Chinese — the reference dictionary (spec v2.33 §1.2).
 * `Dict` is derived from this object's shape; `en.ts` must have exactly the same keys and
 * function signatures or `npm run typecheck` fails. Values are strings, or functions when a
 * sentence carries a number, a name or a plural. Island names, nicknames and word lists are
 * never translated.
 */
import { QUEST_HITS, QUEST_MATCHES, type CoinTag } from '@typewizard/shared';

/**
 * docs/SPEC-weapon-card.md: the numbers a weapon's description shows — damage already times the player's attack, times in seconds.
 * Filled by the 法杖 tab from shared/weapons.ts and the constants; a field a weapon does not use is whatever the constants say.
 */
export interface WeaponNums {
  hit: number;
  ult: number;
  burn: number;
  burnSec: number;
  slowSec: number;
  stacks: number;
  freezeSec: number;
  decaySec: number;
  shatter: number;
  ultFreezeSec: number;
  castSec: number;
  markSec: number;
  stunSec: number;
  vine: number;
  wakeSec: number;
  /** docs/SPEC-star-staff.md: a word's stars after the first (normal / ultimate), and the ultimate's last straight stretch. */
  rest: number;
  ultRest: number;
  commitSec: number;
  /** docs/SPEC-wind-staff.md: the gust's width (normal / ultimate, degrees) and its least damage (normal / ultimate). */
  gustDeg: number;
  ultGustDeg: number;
  gustMin: number;
  ultGustMin: number;
  /** docs/SPEC-wind-staff.md: how long the wind staff's ultimate pins (s). */
  pinSec: number;
}

export const zhTW = {
  common: {
    /** The header button home (the arrow stays in the component). */
    backToLobby: '大廳',
    toLobby: '回大廳',
    cancel: '取消',
    confirm: '確認',
    back: '返回',
    start: '開始',
    default: '預設',
    connecting: '連線中…',
    loadFailed: '讀取失敗，請稍後再試',
    privacy: '隱私權政策',
    /** SPEC-launch-fixes §1.3: /terms.html, next to the privacy link (lobby and settings footers). */
    terms: '服務條款',
    /** The lobby footer's links to /how-to-play.html and /faq.html (docs/SPEC-seo-basics.md §3; English-only pages). */
    howToPlay: '玩法說明',
    faq: '常見問題',
    gotIt: '知道了',
    guest: '訪客',
    coins: '金幣',
    stats: '戰績',
    shop: '商店',
    account: '帳號',
    logout: '登出',
    /** Between the names of a list (「Google、Discord」). */
    listSep: '、',
  },
  nav: {
    shop: '商店',
    mail: '信箱',
    settings: '設定',
    needAccount: '需要帳號',
    playFirst: '先玩一場',
    lobbyMenu: '大廳選單',
  },
  lobby: {
    character: '角色',
    joinRoom: '加入房間',
    roomCode: '房間代碼',
    join: '加入',
    yourNick: '你的暱稱',
    nick: '暱稱',
    matching: '配對中',
    creating: '建立中…',
    createRoom: '建立房間',
    // v2.33.2 lobby redesign
    changeWeapon: '更換法杖',
    matchNow: '配對',
    cancelMatch: '取消配對',
    chooseMode: '選擇模式',
    /** docs/SPEC-lobby-mode-panel.md: the 自訂 card's layer (create / join a room). */
    createRoomDesc: '自己當房主，選擇模式、規則與單字表',
    joinRoomDesc: '輸入朋友給的房間代碼',
    inviteFriends: '邀請好友',
    /** The button under the magic circle. */
    modeButton: (mode: string) => `模式：${mode} ▾`,
    modeLabel: '模式',
    viewStats: '查看戰績',
    events: '活動',
    eventCount: (n: number) => `${n} 項`,
    eventExpand: '展開',
    eventCollapse: '收起',
    shardsTip: '魔力碎片：對戰中獲得',
    /** The mode panel's cards (LobbyPage LOBBY_MODES). */
    modes: {
      duel: { name: '一般賽', desc: '輕鬆來一場，不計段位分', players: '2 人', rules: ['一局定勝負', '法杖任選'] },
      ranked: { name: '排位賽', desc: '天穹試煉，勝負計入段位分', players: '2 人', rules: ['三戰兩勝', '法杖不重複'] },
      /** docs/SPEC-pve-entrance.md §1.3: with it picked, START opens the chapter map. */
      dungeon: { name: '副本', desc: '單人闖關，拿經驗與碎片', players: '1 人', rules: ['單人闖關', '逐章解鎖'] },
      /** docs/SPEC-lobby-mode-panel.md: not a pick — its card opens 建立房間 / 加入房間. */
      custom: { name: '自訂', desc: '開房間和朋友對戰', players: '房間', rules: ['邀請好友', '自選單字表'] },
    },
    /** docs/SPEC-ranked-season.md §2: the locked 排位賽 card. */
    rankedLocked: (n: number, need: number) => `收集 ${need} 把武器就能打（${n} / ${need}）`,
    /** docs/SPEC-dungeon-new-badge.md §1.2: the corner tag on the 模式 button and the 副本 card until the chapter map is first entered. */
    newBadge: 'NEW',
    /** The right column's events (LobbyPage LOBBY_EVENTS). */
    eventList: {
      /** docs/SPEC-dungeon-new-badge.md §1.1: a click picks 副本 (no page); its badge only until the chapter map is first entered. */
      dungeon: { title: '副本開放', sub: '單人闖關，拿經驗與碎片', badge: 'NEW' },
      daily: { title: '每日任務', sub: '打完自動入帳', badge: '' },
    },
    /** docs/SPEC-daily-quests.md: the 每日任務 rows (progress and coins are numbers beside them). */
    quests: { daily: '每日首勝', matches: `打完 ${QUEST_MATCHES} 場`, hits: `命中 ${QUEST_HITS} 發`, all: '全部完成' },
  },
  room: {
    title: '房間',
    host: '房主',
    /** docs/SPEC-share-menu.md §1.4: the invite the menu posts to X, Reddit, Bluesky — English in every language (whoever reads it may not read ours) */
    invite: (code: string) => `Join me for a typing battle in TypeWizard! Room code ${code}`,
    codeAria: (spaced: string) => `房間代碼 ${spaced}`,
    /** docs/SPEC-share-menu.md §1.4: the button that opens the invite menu */
    inviteButton: '邀請',
    copyLink: '複製連結',
    copyCode: '複製代碼',
    shareHint: '把代碼傳給朋友，他們不用帳號',
    you: '（你）',
    /** docs/SPEC-room-ready.md */
    ready: '準備',
    unready: '取消準備',
    removeBot: '移除機器人',
    removeNamed: (nick: string) => `移除 ${nick}`,
    hiddenWeapon: '對手的武器開局才看得到',
    lockedWeapon: (weapon: string, why: string) => `${weapon}：${why}`,
    players: '玩家',
    playingNote: '對局進行中…打完就能一起玩',
    waitingFriend: '等朋友加入…',
    addBot: '+ 機器人',
    botWeapon: '機器人武器',
    randomEach: '隨機（每隻各自抽）',
    random: '隨機',
    botSpeed: '機器人速度',
    wordsMin: (min: number) => `至少 ${min} 個字`,
    wordsMinHave: (min: number, have: number) => `至少 ${min} 個字（現在 ${have} 個）`,
    /** `cap`: only the first `cap` words are used (null: all of them). */
    wordsOk: (n: number, letters: string, cap: number | null) => `${n} 個字 · ${letters} 字母${cap !== null ? `（只用前 ${cap} 個）` : ''}`,
    ignored: (count: number, list: string, more: boolean) => `忽略了 ${count} 個：${list}${more ? ' …' : ''}`,
    customPlaceholder: (lo: number, hi: number) => `用空白、逗號或換行分隔；只收英文字母，${lo}–${hi} 個字母`,
    /** `n` is already formatted (thousands separators). */
    wordCount: (n: string) => `${n} 字`,
    wordCountMax: (n: string) => `≤ ${n} 字`,
    duel: '對決',
    ffa: '自由混戰',
    rangeFrom: '從',
    rangeTo: '到',
    settings: '設定',
    settingsHost: '設定（房主）',
    settingsOf: (nick: string) => `設定（${nick}）`,
    mode: '模式',
    duelTwo: '對決（2 人）',
    /** docs/SPEC-lobby-mode-panel.md: the rules row (looks only for now: a room match is still one game). */
    rules: '規則',
    rulesSingle: '一局定勝負',
    rulesBo3: '三戰兩勝',
    staffFree: '法杖可重複',
    staffNoRepeat: '法杖不能重複',
    bots: '機器人',
    wordList: '單字表',
    stdOption: (n: string) => `標準 · ${n} 字`,
    tierOption: (min: number, max: number) => `Tier（${min}–${max}，越大越難）`,
    v7000Option: (max: number) => `7000 單（L1–${max}）`,
    customOption: '自訂',
    playingShort: '對局進行中…',
    /** docs/SPEC-room-spectate.md §1.6–1.7: battle and spectator seats, kick, change of outfit. */
    battle: '對戰',
    vs: 'VS',
    spectators: '觀戰席',
    sitDown: '上場',
    standUp: '觀戰',
    kick: '請出房間',
    kickNamed: (nick: string) => `請 ${nick} 離開房間`,
    dress: '換裝',
    spectatingNote: '你在觀戰席：開打後一起觀戰',
    leave: '離開房間',
    entering: '進入房間中…',
  },
  /** Why a private room cannot start (shared `StartBlock`; see `startBlockText`). */
  startBlock: {
    playing: '對局進行中',
    need: (n: number) => `還差 ${n} 人`,
    duel_two: '對決只能 2 人',
    ffa_max: (max: number) => `自由混戰最多 ${max} 人`,
    words_min: (min: number, have: number) => `單字表至少 ${min} 個字（現在 ${have} 個）`,
    not_ready: (n: number) => `還有 ${n} 人沒準備`,
    no_human: '戰鬥席上至少要有一位玩家',
  },
  /** S2C `error` codes (shared `ErrorCode`). */
  error: {
    handle_required: '先取一個名字',
    weapon_locked: '這把武器還沒解鎖',
    ranked_locked: '收集 3 把武器才能打排位賽',
    joined_elsewhere: '這個帳號在另一個分頁開始了對局，這裡已退出',
    no_seat: '這場對局已經結束或座位已不在，回到大廳',
    draining: '伺服器正在更新，約三分鐘後再試',
    match_aborted: '伺服器重新啟動，這場不計',
    room_not_found: '房間不存在或已關閉',
    room_full: '房間已滿',
    room_playing_full: '房間已滿（對局進行中）',
    room_not_host: '只有房主可以這樣做',
    room_words: '單字表格式不對',
    room_cant_start: '現在還不能開始',
    room_rate_limited: '建立房間太頻繁，請稍後再試',
    room_kicked: '你被請出房間',
    sandbox_off: '伺服器沒有開沙盒（SANDBOX=1）',
    dungeon_off: '伺服器沒有開副本（DUNGEON=1）',
    dungeon_no_session: '連線還沒有帳號，請重新整理後再試',
    dungeon_locked: '這一關還沒開放',
    dungeon_rate_limited: '開場太頻繁了，等一分鐘再試',
    server_full: '伺服器已滿，稍後自動重試',
    network_full: '這個網路的連線數已達上限',
  },
  weapon: {
    locked: '這把武器還沒解鎖',
    /** docs/SPEC-weapon-card.md: the weapon card's two blocks, and its three bars (speed also as a number). */
    basic: '普通攻擊',
    ult: (name: string) => `大招・${name}`,
    ultWhen: '共鳴滿時施放',
    rating: { damage: '傷害', speed: '速度', control: '控制' },
    difficulty: '上手難度',
    /** the speed bar's number for a fixed-cast weapon (thunder): its time to arrive, not a speed */
    arriveIn: (sec: number) => `${sec} 秒到達`,
    /** a bar's level for a screen reader */
    ratingOf: (label: string, n: number, max: number) => `${label} ${n}／${max}`,
    lockLevel: (level: number, now: number) => `Lv ${level} 解鎖（現在 Lv ${now}）`,
    lockShop: (price: string) => `商店 ${price} 金幣`,
    /** docs/SPEC-shop.md: a shop weapon below its level / not sold for coins. */
    lockShopLevel: (level: number, price: string) => `Lv ${level} 起・商店 ${price} 金幣`,
    /**
     * docs/SPEC-weapon-card.md: each weapon — two tags (its role), the basic attack and the ultimate (`{w:…}` drawn bold in the weapon's
     * colour). Every number comes in `n` (computed from shared/weapons.ts and the constants), never written here.
     */
    wand: {
      name: '法杖',
      /** the lobby's staff button (only there; everywhere else the full name) */
      shortName: '法杖',
      tags: '高威力 · 單純直擊',
      basic: (n: WeaponNums) => `普通攻擊造成 {w:${n.hit} 傷害}。`,
      ultName: '奧術光彈',
      ult: (n: WeaponNums) => `射出一發強力光彈，命中造成 {w:${n.ult} 傷害}。`,
      /** docs/SPEC-weapon-card.md: the statuses the description names (凍結, 僵直), explained under the two blocks */
      notes: [] as string[],
    },
    fire: {
      name: '火杖',
      shortName: '火杖',
      tags: '持續傷害 · 範圍灼燒',
      basic: (n: WeaponNums) => `普通攻擊造成 {w:${n.hit} 傷害}，並在落點{w:燃燒持續 ${n.burnSec} 秒}，對其上的對手造成{w:每秒 ${n.burn} 傷害}。`,
      ultName: '烈火燎原',
      ult: (n: WeaponNums) =>
        `命中造成 {w:${n.ult} 傷害}，落地掀起一圈火焰，讓{w:除了施術者腳下以外的每座島燃燒 ${n.burnSec} 秒}，{w:每秒 ${n.burn} 傷害}。`,
      notes: [] as string[],
    },
    frost: {
      name: '冰杖',
      shortName: '冰杖',
      tags: '干擾傳送 · 凍結控場',
      basic: (n: WeaponNums) =>
        `普通攻擊造成 {w:${n.hit} 傷害}並疊加 {w:1 層寒冰}：每層使對方傳送延遲 ${n.slowSec} 秒，疊滿 ${n.stacks} 層{w:凍結 ${n.freezeSec} 秒}；寒冰每 ${n.decaySec} 秒消退 1 層。\n{w:破冰}：處於凍結狀態的對手被子彈擊中，會破冰並受到 {w:${n.shatter} 傷害}。`,
      ultName: '冰霜新星',
      ult: (n: WeaponNums) => `命中造成 {w:${n.ult} 傷害}，並{w:凍結對方 ${n.ultFreezeSec} 秒}。`,
      notes: ['{w:凍結}：處於凍結狀態的對手無法施法，可中斷傳送'],
    },
    thunder: {
      name: '雷杖',
      shortName: '雷杖',
      tags: '瞬間直擊 · 遠距離',
      basic: (n: WeaponNums) => `普通攻擊施放 {w:${n.castSec} 秒}後到達，{w:無視距離}，命中造成 {w:${n.hit} 傷害}。`,
      ultName: '天雷',
      ult: (n: WeaponNums) => `鎖定對手，{w:${n.markSec} 秒後落下天雷}：造成 {w:${n.ult} 傷害}並{w:僵直 ${n.stunSec} 秒}。`,
      notes: ['{w:僵直}：處於僵直狀態無法施法，可中斷傳送'],
    },
    vine: {
      name: '藤杖',
      shortName: '藤杖',
      tags: '佈陣 · 吸血',
      basic: (n: WeaponNums) =>
        `普通攻擊丟出一顆種子，命中造成 {w:${n.hit} 傷害}；落地長出{w:一層藤蔓}（可疊加）。\n{w:生生不息}：施術者在同一座島站穩 ${n.wakeSec} 秒後可喚醒藤蔓：對其上對手造成{w:每秒 ${n.vine} × 層數傷害}，並{w:回復造成傷害一半的血量}。傳送、開盾、受到控制效果，會中斷生生不息。`,
      ultName: '播種',
      notes: [] as string[],
      ult: (n: WeaponNums) => `往{w:每一座島}各丟一顆種子，各造成 {w:${n.ult} 傷害}，並長出一層藤蔓。`,
    },
    star: {
      name: '星杖',
      shortName: '星杖',
      tags: '連射 · 字字成星',
      basic: (n: WeaponNums) =>
        `字的{w:每個字母}化成一顆星，聚在打字框上方，再一顆一顆射向那座島：第一顆造成 {w:${n.hit} 傷害}，之後每顆 {w:${n.rest} 傷害}。`,
      ultName: '萬星獵殺',
      ult: (n: WeaponNums) =>
        `放出 {w:1.5 倍}的星，像導彈一樣{w:追著對手}飛，第一顆 {w:${n.ult} 傷害}，之後每顆 {w:${n.ultRest} 傷害}；落地前 {w:${n.commitSec} 秒}不再轉彎，那時才傳送走就砸到地上。`,
      notes: [] as string[],
    },
    wind: {
      name: '風杖',
      shortName: '風杖',
      tags: '扇形 · 越近越痛',
      basic: (n: WeaponNums) =>
        `朝那座島噴出一道 {w:${n.gustDeg}°} 的扇形風，往外推進，經過誰就打誰；{w:越近越痛}：最多 {w:${n.hit} 傷害}，越遠越弱，最少 {w:${n.gustMin}}。風到之前傳送走就閃掉。`,
      ultName: '風縛',
      ult: (n: WeaponNums) =>
        `噴出一道 {w:${n.ultGustDeg}°} 的風，最多 {w:${n.ult} 傷害}，越遠越弱，最少 {w:${n.ultGustMin}}；打中的人 {w:${n.pinSec} 秒}內{w:不能傳送}（還能打字、開護盾）。`,
      notes: [] as string[],
    },
  },
  /** Shop items by id (shared `SHOP_ITEMS`). */
  item: {
    trail_gold: { name: '金色拖尾', desc: '子彈拖著金色的光。' },
    trail_violet: { name: '紫羅蘭拖尾', desc: '子彈拖著紫色的光。' },
    trail_rose: { name: '玫瑰拖尾', desc: '子彈拖著粉紅色的光。' },
    name_gold: { name: '金色名牌', desc: '名字變成金色。' },
    name_frost: { name: '冰霜名牌', desc: '冰藍色的名字，帶一圈微光。' },
    name_star: { name: '星星稱號', desc: '名字前面多一顆星。' },
    name_spark: { name: '閃光稱號', desc: '名字前面多一道閃光。' },
    weapon_frost: { name: '冰杖', desc: '解鎖冰杖：減速、疊滿凍結。' },
    weapon_thunder: { name: '雷杖', desc: '解鎖雷杖：不看距離的直擊。' },
    weapon_vine: { name: '藤杖', desc: '解鎖藤杖：種藤佈滿地圖，站穩 1.5 秒藤就醒來咬人。' },
    // docs/SPEC-shop.md: outfit sets and weapon skins (no art yet)
    hat_white: { name: '白袍巫師帽', desc: '洗得雪白的尖帽，繫著一圈金色緞帶。' },
    body_white: { name: '白袍', desc: '純白長袍與滾金邊的披風，襟前別著一枚紫晶胸針。' },
    hat_black: { name: '黑袍巫師帽', desc: '夜色般的尖帽，繫著一圈金色緞帶。' },
    body_black: { name: '黑袍', desc: '炭黑長袍與滾金邊的披風，安靜得像影子。' },
    hat_red: { name: '紅袍巫師帽', desc: '火紅的尖帽，遠遠就看得見。' },
    body_red: { name: '紅袍', desc: '深紅長袍與滾金邊的披風，像一團不熄的火。' },
    hat_brown: { name: '棕袍巫師帽', desc: '樸實的大地色尖帽，戴久了更有味道。' },
    body_brown: { name: '棕袍', desc: '棕色長袍與滾金邊的披風，學徒們最愛的旅行裝。' },
    hat_wanderer: { name: '林間旅人巫師帽', desc: '綴著羽毛、莓果與橡實的尖帽，沾著走過每一座浮島的晨露。' },
    hat_academy: { name: '魔法學院巫師帽', desc: '學院制式的深紫尖帽，帽身別著金色 TW 院徽。' },
    body_academy: { name: '魔法學院制服', desc: '金邊深紫披風配上奶油色前襟長袍，胸前繡著學院的徽記。' },
    hat_academywhite: { name: '魔法學院白帽', desc: '象牙白的學院尖帽，金色帽帶上別著金色 TW 院徽。' },
    body_academywhite: { name: '魔法學院白袍', desc: '淡藍滾邊的象牙白披風扣著藍寶石，配上象牙白長袍，胸前別著金色院徽。' },
    body_wanderer: { name: '林間旅人衣裝', desc: '葉片披風搭配旅行長袍，風一吹就沙沙作響。' },
    hat_starweaver: { name: '星辰織法者之冠', desc: '綴著新月與星星的尖帽，帽簷底下藏著一片夜空。' },
    body_starweaver: { name: '星辰織法者法衣', desc: '星紋法衣披上流光星雲披風，以一枚星形胸針扣起。' },
    hat_dragonkin: { name: '熾焰龍裔角冠', desc: '用古龍斷角打造的冠冕。' },
    body_dragonkin: { name: '熾焰龍裔戰袍', desc: '龍鱗織成的法袍，斗篷展開像一對收起的龍翼。' },
    // docs/SPEC-fx-slots.md
    tele_starweaver: { name: '星辰傳送', desc: '畫出一個立體的星座，順著星圖消失。' },
    shield_starweaver: { name: '星辰護盾', desc: '鑽石切面的水晶外殼，裡面流動著星空。' },
    // docs/SPEC-fx-recolor.md: the default swirl and dome recoloured
    tele_white: { name: '月白傳送', desc: '銀白色的漩渦，像月光一樣把你帶走。' },
    shield_white: { name: '月白護盾', desc: '泛著冷光的銀白六角護盾。' },
    tele_black: { name: '墨影傳送', desc: '墨色的煙霧捲起，只留下一圈淡淡的銀光。' },
    shield_black: { name: '墨影護盾', desc: '深墨色的六角護盾，邊緣透著銀光。' },
    tele_gold: { name: '金輝傳送', desc: '金色的光帶旋起，閃一下就到了另一座島。' },
    shield_gold: { name: '金輝護盾', desc: '暖金色的六角護盾，亮得耀眼。' },
    tele_red: { name: '赤紅傳送', desc: '赤紅的漩渦一捲，人就不見了。' },
    shield_red: { name: '赤紅護盾', desc: '赤紅色的六角護盾，像燒紅的晶石。' },
    wskin_amethyst: { name: '紫晶法杖', desc: '白晶纏繞的杖身綴著紫晶，杖頭托著一顆緩緩轉動的浮空寶珠。' },
    wskin_mithril: { name: '秘銀法杖', desc: '法杖的秘銀造型，杖頭嵌著冷光水晶。' },
    wskin_moltencore: { name: '烈焰法杖', desc: '火杖的精良造型，杖身像燃燒的枝條，杖頭是一團烈焰。' },
    wskin_everfrost: { name: '寒冰法杖', desc: '冰杖的精良造型，霜晶杖身托著冰藍晶球，掛著一片雪花。' },
    wskin_skywrath: { name: '迅雷法杖', desc: '雷杖的精良造型，金色刃片環繞閃著雷紋的晶球。' },
    wskin_worldtree: { name: '綠藤法杖', desc: '藤杖的精良造型，藤蔓纏著翠綠晶球，枝頭開著小花。' },
    wskin_voidstar: { name: '星辰權杖', desc: '新月托著星形紫晶的法杖：蓄力時星座點亮，揮杖劃出新月，留下閃爍的星軌。' },
    wskin_phoenix: { name: '鳳凰涅槃', desc: '火杖的不死鳥造型，火焰化成一對羽翼。' },
    wskin_frostqueen: { name: '霜后權杖', desc: '冰杖的女王造型，冰晶排成一頂王冠。' },
    wskin_stormlord: { name: '萬雷審判', desc: '雷杖的審判造型，雷雲在杖頂盤旋。' },
    wskin_groveheart: { name: '森靈之心', desc: '藤杖的森靈造型，杖心是一顆發光的種子。' },
  },
  /** Word lists for people (`wordListLabel`, `wordListLetters` in i18n/index.ts). */
  words: {
    std: '標準',
    tier: (range: string) => `Tier ${range}`,
    v7000: (range: string) => `7000 單 L${range}`,
    custom: (n: number) => `自訂 ${n} 字`,
    letters: (lo: number, hi: number) => `${lo}–${hi} 字母`,
    /** docs/SPEC-first-match-teaches.md §1.3: one letter count only (Tier 0: 1) */
    lettersOne: (n: number) => `${n} 字母`,
    labelLetters: (label: string, letters: string) => `${label} · ${letters}`,
    customList: '自訂單字表',
    /** docs/SPEC-game-guide.md §1.6: the game guide's own lists (guide1: Tier 0 + common two-letter words) */
    guide: '入門',
  },
  match: {
    /** docs/SPEC-game-guide.md §1.6 (docs/SPEC-first-match-teaches.md §1.6): the game guide's one cue, under the island to type (a phone: names its send key) */
    guideLine: '打這個單字並按空白！',
    guideLinePhone: (send: string) => `打這個單字並按「${send}」！`,
    /** §1.6: the same cue while my rage is full — its capitals version (a phone: the ultimate key, a toggle, then the send key) */
    guideUltLine: '用大寫打這個單字並按空白！',
    guideUltLinePhone: (ult: string, send: string) => `按「${ult}」，再打這個單字並按「${send}」！`,
    introTitle: '配對成功',
    privateNote: '私人房不計經驗與魔力碎片',
    again: '再來一場',
    /** v2.34.6: the results screen's first button after a private-room match. */
    backToRoom: '回到房間',
    /** docs/SPEC-room-seat.md §3: the match screen's leave button and its surrender dialog. */
    leave: '離開',
    surrenderTitle: '投降？',
    surrenderBody: '離開就是投降：對手直接獲勝，這場不給經驗與魔力碎片。',
    surrenderStay: '繼續對戰',
    surrenderConfirm: '投降離開',
    /** docs/SPEC-room-spectate.md §1.3: watching — the HUD tag and the leave dialog (leaving the room, not surrendering). */
    spectating: '觀戰中',
    /** docs/SPEC-connection-warning.md §2: the match's status line while the pings come back late. */
    unstable: '連線不穩',
    leaveWatchTitle: '離開房間？',
    leaveWatchBody: '離開觀戰會回到大廳，對局照常進行；用代碼可以再進來。',
    leaveWatchStay: '繼續觀戰',
    leaveWatchConfirm: '離開房間',
    /** spec level-stats: the level-up line on the results screen (attack only when it changed). */
    hpMax: (from: number, to: number) => `生命 ${from} → ${to}`,
    attack: (from: number, to: number) => `攻擊 ${from} → ${to}`,
    fastestWin: (time: string) => `最快獲勝 ${time}`,
    longestStreak: '最長連勝',
    coinsLeft: '提早離開',
    coinsBase: (n: number) => `打完 ${n}`,
    coinsWin: (n: number) => `勝利 +${n}`,
    coinsDraw: (n: number) => `平手 +${n}`,
    /** docs/SPEC-ranked-bo3.md: a whole series' coins */
    coinsGames: (games: number, n: number) => `打完 ${games} 局 ${n}`,
    coinsWins: (n: number) => `勝場 +${n}`,
    coinsSweep: (n: number) => `直落二 +${n}`,
    /** spec coin-highlights §3.2: one per highlight / milestone / first win on the coin line. */
    coinTag: {
      flawless: (n: number) => `完勝 +${n}`,
      close: (n: number) => `險勝 +${n}`,
      comeback: (n: number) => `逆轉 +${n}`,
      dominant: (n: number) => `大勝 +${n}`,
      deadeye: (n: number) => `神準命中 +${n}`,
      sharp: (n: number) => `精準詠唱 +${n}`,
      nimble: (n: number) => `靈巧閃避 +${n}`,
      parry: (n: number) => `妙手格擋 +${n}`,
      guard: (n: number) => `堅實防禦 +${n}`,
      finisher: (n: number) => `致勝一擊 +${n}`,
      valiant: (n: number) => `雖敗猶榮 +${n}`,
      streak3: (n: number) => `三連勝 +${n}`,
      streak5: (n: number) => `五連勝 +${n}`,
      streak10: (n: number) => `十連勝 +${n}`,
      daily: (n: number) => `每日首勝 +${n}`,
      questMatches: (n: number) => `任務：打完 ${QUEST_MATCHES} 場 +${n}`,
      questHits: (n: number) => `任務：命中 ${QUEST_HITS} 發 +${n}`,
      questAll: (n: number) => `每日任務全部完成 +${n}`,
    } satisfies Record<CoinTag, (n: number) => string>,
  },
  /** v2.33.3 the currency's name (its icon: client/src/currency.tsx). */
  currency: {
    soft: '魔力碎片',
  },
  /** v2.33.3 the results screen (pages/ResultsPage.tsx, components/XpBar.tsx). Titles and subtitles live here, together. */
  /** docs/SPEC-trophies.md: the nine wizard ranks (段位) and their 0–400 rank points. */
  arena: {
    name: {
      apprentice: '學徒',
      novice: '見習法師',
      mage: '法師',
      runecaster: '資深法師',
      elementalist: '高階法師',
      arcanist: '導師',
      archmage: '大法師',
      legend: '傳說巫師',
    },
    points: '段位分',
    ladder: '段位',
    toNext: (n: number, name: string) => `再 ${n} 分升到${name}`,
    top: '已經是最高的段位',
    kept: '這一段不會掉段',
    promoted: (name: string) => `升段！${name}`,
    demoted: (name: string) => `降到${name}`,
    /** docs/SPEC-rank-divisions.md §5: a new division inside the same rank. */
    divisionUp: (name: string) => `晉級！${name}`,
    guard: '降級保護：掉到 0 分會先停住一次，再輸才降段',
    dialog: {
      open: '看所有段位',
      close: '關閉',
      prev: '上一個段位',
      next: '下一個段位',
    },
    guarded: '降級保護：停在 0 分，再輸一場就會降段',
    /** docs/SPEC-ranked-season.md §5: the season dialog and the profile's season line. */
    season: {
      title: (n: number) => `第 ${n} 賽季開始！`,
      label: (n: number) => `第 ${n} 賽季`,
      body: '只有排位賽會加減段位分，一般賽可以放心練習。',
      start: (points: string) => `預計從段位分 ${points} 開始（第一場排位時決定）`,
      goRanked: '去打排位',
      ok: '知道了',
      unplaced: '打第一場排位賽就會定出你的段位',
    },
  },
  /** docs/SPEC-ranked-bo3.md: the series page between a ranked series' games, and its line on the results. */
  series: {
    title: (game: number) => `排位賽 · 第 ${game} 局`,
    overTitle: '排位賽結束',
    gameOver: (game: number) => `排位賽 · 第 ${game} 局結束`,
    won: '你贏了這局！',
    lost: '這局輸了',
    nobody: '這局沒有人贏',
    draw: '平手，這局重打',
    next: (s: number) => `${s} 秒後選下一局的武器`,
    used: '用過了',
    confirm: '鎖定',
    waiting: (w: string) => `已鎖定${w}，等對手`,
    oppPicked: '已鎖定',
    oppPicking: '選擇中…',
    oppGaveUp: '對手認輸，你贏下系列賽！',
    gaveUp: '你放棄了這個系列賽',
    back: '回大廳',
    giveUp: '放棄系列賽',
    giveUpAsk: '放棄的話整個系列賽算輸，確定嗎？',
    stay: '繼續比',
    line: '系列賽',
    vs: '對',
    acc: '準確',
    average: '平均',
    gameN: (n: number) => `第 ${n} 局`,
    result: { win: '勝', loss: '敗', draw: '平' },
  },
  results: {
    title: { win: 'VICTORY', loss: 'DEFEAT', draw: 'DRAW' },
    /** docs/SPEC-results-secondary-actions.md §4: a loss reads as a step forward, not a scolding */
    sub: { win: '咒語無人能擋', loss: '每一場對決，都是魔法修行的一步。', draw: '勢均力敵' },
    /** docs/SPEC-room-spectate.md §1.3: the line under the title for a spectator. */
    winner: (nick: string) => `${nick} 獲勝`,
    kills: '擊殺',
    deaths: '死亡',
    hp: 'HP',
    hpLeft: (n: number) => `HP ${n}`,
    /** spec results-radar §1: the radar's five axes. */
    axis: { speed: '速度', accuracy: '準確', hit: '命中', dodge: '閃避', reaction: '反應' },
    wpm: 'WPM',
    /** docs/SPEC-results-secondary-actions.md §10: the big accuracy beside the big WPM */
    acc: 'ACC',
    accuracy: '準確率',
    vs: 'VS',
    you: '你',
    newRecord: '新紀錄！',
    xpGain: (n: number) => `+${n} XP`,
    levelUp: (from: number, to: number) => `升級！Lv ${from} → ${to}`,
    reward: '本場獎勵',
    /** docs/SPEC-results-secondary-actions.md §6: XP, 魔力碎片 and the level bar in one box */
    harvest: '本場收穫',
    xpLabel: '經驗值',
    toNext: (n: number, level: number) => `距離 Lv ${level} 還差 ${n} XP`,
    maxLevel: '已達最高等級',
    /** docs/SPEC-results-secondary-actions.md §5: the line under the big WPM (my latest public duels before this one) */
    wpmFaster: (n: number, d: number) => `比之前 ${n} 場平均快 ${d}`,
    /** docs/SPEC-results-secondary-actions.md §15: the WPM trend over my latest duels (this one included) */
    trendTitle: (n: number) => `最近 ${n} 場 WPM`,
    trendAvg: (n: number) => `${n} 場平均`,
    trendNow: (wpm: number) => `這場 ${wpm}`,
    /** docs/SPEC-results-secondary-actions.md §7: one or two lines under the radar — my clearest edge and my clearest gap */
    /** §19: the tags in front of the verdict lines */
    verdictStrong: '優勢',
    verdictWeak: '可加強',
    verdict: {
      even: '雙方各項能力不相上下。',
      strong: {
        speed: '施法迅速，搶得先機。',
        accuracy: '咒語輸入精準，施法穩定。',
        hit: '咒語命中率出色。',
        dodge: '走位靈活，善於閃避。',
        reaction: '反應敏捷，應對迅速。',
      },
      weak: {
        speed: '加快輸入，搶占先機。',
        accuracy: '穩定輸入，減少失誤。',
        hit: '掌握時機，提高命中率。',
        dodge: '靈活走位，避開攻擊。',
        reaction: '留意戰局，及時應對。',
      },
    },
    /** docs/SPEC-results-secondary-actions.md §11: this match's honour titles (only when earned; never coins) */
    /** docs/SPEC-results-secondary-actions.md §11/§26: a title, its short line, and how it is earned (on hover) */
    honor: {
      untouchable: { name: '毫髮無傷', desc: '無傷獲勝', how: '獲勝，對手至少攻擊 6 次，全程沒有受到任何傷害（回血不算抵銷）' },
      comeback: { name: '絕地逆轉', desc: '從大幅落後中獲勝', how: '獲勝，且曾在血量 35% 以下、落後對手 30 個百分點以上' },
      impenetrable: { name: '不落壁壘', desc: '格擋多次大招', how: '用護盾格擋對手的大招至少 2 次' },
      absolute: { name: '絕對防禦', desc: '格擋敵方大招', how: '用護盾格擋對手的大招' },
      flawless: { name: '完美詠唱', desc: '零失誤的詠唱', how: '送出至少 25 次，打字準確率 100%' },
      unerring: { name: '咒無虛發', desc: '每發都命中', how: '施放至少 10 發，命中率 100%' },
      brink: { name: '一線生機', desc: '極限血量獲勝', how: '獲勝，結束時血量 5% 以下' },
      newHeights: { name: '超越自我', desc: '突破速度紀錄', how: '這場打破 WPM 個人紀錄（之前至少打過 5 場 30 秒以上的公開對戰）' },
      battleMaster: { name: '攻守兼備', desc: '命中與閃避俱佳', how: '施放與被攻擊都至少 10 次，命中率與閃避率都在 75% 以上' },
      phantom: { name: '幻影行者', desc: '出色閃避表現', how: '對手至少攻擊 6 次，閃避率 85% 以上' },
      reflexes: { name: '瞬息應變', desc: '反應極為敏捷', how: '至少 8 次反應，平均反應 0.5 秒以內，而且比對手快 40% 以上' },
      unbreakable: { name: '堅不可摧', desc: '多次成功格擋', how: '用護盾成功格擋至少 5 次' },
      swift: { name: '迅捷施法者', desc: '速度表現優異', how: 'WPM 60 以上且是對手的 1.2 倍以上，或 WPM 90 以上' },
      precision: { name: '精準施法者', desc: '極高準確率', how: '送出至少 15 次，打字準確率 95% 以上' },
    },
    keyAgain: 'Enter',
    keyLobby: 'Esc',
    /** docs/SPEC-gm-report-entry.md §1: write to the GM about this match */
    reportMatch: '回報這場對局',
    /** docs/SPEC-results-secondary-actions.md §20: 回報這場對局's two choices */
    reportMenu: {
      opp: (name: string) => `檢舉 ${name}`,
      oppSub: '疑似外掛、名字不當、惡意行為',
      problem: '遊戲問題',
      problemSub: 'Bug、連線、畫面或其他問題，寫信給 GM',
    },
  },
  /** docs/SPEC-newcomer-path.md §1.3: the reward page (components/RewardOverlay.tsx), one theme at a time. */
  reward: {
    /** the small line on top */
    kicker: { level: '升級', set: '套裝完成', quests: '每日任務', frame: '新頭像框' },
    /** docs/SPEC-pve-flawless.md §4: the `frame` page — the frame's name, how it was earned, the key to /me. */
    frameGot: (name: string) => `得到「${name}」頭像框`,
    frameWear: '到個人頁戴上',
    /** the level page's block when the level-up unlocked a weapon */
    newWeapon: '新武器',
    got: (weapon: string) => `你拿到了${weapon}`,
    level: (n: number) => `Lv ${n}`,
    /** the `level` page's next goal (n = levels to go) */
    goalGate: (n: number, weapon: string) => `再 ${n} 級拿到${weapon}`,
    goalShop: (n: number, weapon: string) => `再 ${n} 級可以在商店買${weapon}`,
    weaponHint: '到法杖切換鍵換上它',
    setDone: (name: string) => `${name} 套裝完成`,
    setBody: '兩件都是你的了。',
    /** docs/SPEC-quest-reward.md §1.2: the `quests` page (the three rows reuse lobby.quests) */
    questsDone: '今日任務全部完成',
    questsBonus: '全部完成獎勵',
    questsTotal: (n: number) => `今天的任務一共拿到 ${n} 金幣`,
    /** an outfit set's name by its `set` id (shared SHOP_ITEMS); a missing one falls back to the body's item name */
    setName: {
      white: '白袍',
      black: '黑袍',
      red: '紅袍',
      brown: '棕袍',
      wanderer: '林間旅人',
      academy: '魔法學院',
      academywhite: '魔法學院白袍',
      starweaver: '星辰織法者',
      dragonkin: '熾焰龍裔',
    } as Record<string, string>,
    continue: '繼續',
  },
  /**
   * docs/SPEC-newcomer-path.md §1.4: the share button (share.ts). The sentences are English in every language (whoever reads them is
   * not this player); the link is added after them.
   */
  share: {
    button: '分享',
    copied: '已複製',
    /** the clipboard refused: the text in a field to copy by hand */
    manual: '請手動複製這段文字：',
    /** docs/SPEC-share-menu.md §1.1: the menu's items (the sites keep their own names) */
    menu: '分享選單',
    copyImage: '複製圖片',
    /** §1.2: no picture clipboard — the item downloads it; after a download */
    downloadImage: '下載圖片',
    downloaded: '已下載',
    copyLink: '複製連結',
    preview: '分享圖預覽',
    sites: { x: 'X', reddit: 'Reddit', bluesky: 'Bluesky' },
    /**
     * docs/SPEC-share-menu.md §1.2: the words on the share picture — English in every language, as the sentences below: a big line
     * and a small line by share code, then the site and the keyboard line at the bottom.
     */
    image: {
      wand: 'Wand earned',
      wandSub: 'My first staff in TypeWizard',
      level: (to: number) => `Level ${to}`,
      levelSub: 'Reached in TypeWizard',
      weapon: 'Fire Staff unlocked',
      weaponSub: 'A new weapon in TypeWizard',
      /** `name`: the set's English name; `setAny` when it has none */
      set: (name: string) => `${name} set complete`,
      setAny: 'Outfit set complete',
      setSub: 'A full outfit in TypeWizard',
      wpm: (wpm: number) => `${wpm} WPM`,
      wpmSub: 'Typed in a TypeWizard duel',
      site: 'typewizard.games',
      tagline: 'A typing duel game. You need a real keyboard.',
    },
    wand: 'I just earned my wand in TypeWizard, a typing duel game. You need a real keyboard:',
    level: (to: number) => `I reached level ${to} in TypeWizard, a typing duel game. You need a real keyboard:`,
    weapon: 'I unlocked the Fire Staff in TypeWizard, a typing duel game. You need a real keyboard:',
    set: 'I completed an outfit set in TypeWizard, a typing duel game. You need a real keyboard:',
    wpm: (wpm: number) => `I typed ${wpm} WPM in a TypeWizard duel. You need a real keyboard:`,
  },
  /** docs/SPEC-mobile-playable.md §1.3: the on-screen keyboard (phone mode). */
  phone: {
    ult: '大招',
    /** the ultimate key's hint while my rage is full (its tooltip / accessible name) */
    ultReady: '共鳴已滿：按這裡再打出對手島嶼的名字，施放大招',
    send: '送出',
    backspace: '刪除',
    /** §1.2: the sign over a phone held sideways */
    rotate: '請把手機轉直',
  },
  /** docs/SPEC-mobile-playable.md §1.9 (was v2.34.1's desktop-only notice): phone mode's first visit in a tab. */
  desktopOnly: {
    title: '用鍵盤玩，體驗最好',
    body: 'TypeWizard 是打字遊戲，建議用有實體鍵盤的電腦開啟。手機也可以玩。',
    ok: '用手機繼續',
  },
  /** SPEC-stale-client-ime §1.1: the server was updated while this page was open. */
  update: {
    body: 'TypeWizard 已經更新，重新整理就能用新版。',
    reload: '重新整理',
  },
  /** SPEC-launch-frontend §1.5: the click-to-start overlay (index.html #splash, ui/splash.ts). */
  splash: {
    prompt: '點一下畫面或按任意鍵開始',
    soundOn: '音效開啟',
    soundOff: '音效已關閉',
  },
  /** SPEC-launch-frontend §1.1: start-up failed (no WebGL, …). */
  fatal: {
    title: '遊戲無法啟動',
    body: '請重新整理再試一次。如果一直發生，請更新瀏覽器，或在瀏覽器設定中開啟「硬體加速」。',
    reload: '重新整理',
  },
  tutorial: {
    /**
     * v2.34 /tutorial (the interactive one). Captions end where the island's name goes (the name is never translated).
     * docs/SPEC-tutorial-split.md §1.12: `{e:…}` `{s:…}` `{h:…}` `{r:…}` `{k:…}` mark a key word, drawn bold in the enemy /
     * empty-island / shield / resonance / key colour (TutorialPage `rich`).
     */
    /** docs/SPEC-tutorial-split.md §1.1: step n of this run's `of` (forced 2, from Settings 4; the records keep the old 1–5 numbering) */
    step: (n: number, of: number) => `第 ${n}／${of} 步`,
    skip: '跳過',
    retry: '再試一次',
    attackCap: '打出{e:對手島嶼}的名字：',
    /** docs/SPEC-tutorial-split.md §1.1: after 對手射你了！ once the clock stops (teleport away from the bolt) */
    teleportCap: '打出{s:空島嶼}的名字{s:傳送躲開}：',
    /** v2.34.5 step 4: shieldWait from the start; once the clock stops shieldCap and the name are added after it. */
    shieldWait: '{e:子彈來了！}',
    shieldCap: '打出{h:自己島嶼}的名字{h:開盾}：',
    ultCap: '{r:共鳴滿了！}打出{e:對手島嶼}名字的{r:全大寫}施放大招：',
    /** v2.34.5 the lock: the word named another island (the hint over your typing); no name = nothing to type in this step. */
    followTarget: (name?: string) => (name ? `照提示打 ${name}` : '照提示來'),
    /** docs/SPEC-tutorial-trim.md §1.2: under the ultimate step's caption (desktop only) */
    capsHint: '按住 {k:Shift} 打字，或先按一下 {k:Caps Lock} 再打字',
    /** docs/SPEC-tutorial-split.md §1.9: the same line once CapsLock is on */
    capsOnHint: '{k:Caps Lock} 已開，直接打就是{r:全大寫}',
    /** docs/SPEC-tutorial-split.md: the part on the step bar, and the two free fights' captions */
    part: (n: 1 | 2) => (n === 1 ? '第一段' : '第二段'),
    part2Title: '第二段：護盾與大招',
    /** docs/SPEC-tutorial-headline.md: the big line in the middle of the screen when something happens */
    headline: {
      attack: '攻擊對手！',
      incoming: '子彈來了！',
      dodge: '子彈來了，傳送躲開！',
      knockOut: '打倒對手！',
      shield: '子彈來了，開盾！',
      rage: '打中對手，累積共鳴！',
      ult: '共鳴滿了，施放大招！',
    },
    /** docs/SPEC-tutorial-headline.md §13: the subtitle under 共鳴滿了，施放大招！ */
    ultSub: '{r:全大寫}施放大招',
    ultSubCapsOn: '{r:全大寫}施放大招',
    ultSubPhone: (ult: string) => `按{k:「${ult}」}施放大招`,
    freeCap: '{e:打倒對手！}',
    rageCap: '打中對手，累積{r:共鳴}',
    /** docs/SPEC-tutorial-split.md §1.11: the line under each free fight's caption */
    freeSub: '打出{e:對手島嶼}的名字{e:攻擊}；子彈飛來時，打出{s:空島嶼}的名字{s:傳送躲開}。',
    rageSub: '打出{e:對手島嶼}的名字{e:攻擊}，打中就會累積{r:共鳴}；子彈飛來時，可以{s:傳送躲開}或{h:開盾}。',
    /** docs/SPEC-tutorial-split.md §1.5: the short labels on the scene (over a wizard, a plate or the resonance bar) */
    cue: {
      attack: '打出這個名字攻擊',
      incoming: '子彈來了！',
      dodge: '打出這個名字傳送',
      shield: '打出這個名字開盾',
      knockOut: '打出這個名字攻擊',
      hitForRage: '打出這個名字攻擊',
      move: '傳送躲開！',
      rage: '共鳴條',
      /** docs/SPEC-tutorial-headline.md §8: over the resonance bar's label, at my hp bar */
      hp: '血量條',
      /** §27: the resonance label once the bar is full (the stop before the ultimate) */
      rageFull: '共鳴條滿了！',
      ult: '打出這個名字的全大寫',
      /** docs/SPEC-tutorial-split.md §1.10: the whole name is typed — send it (the phone names its send key) */
      send: '按空白鍵／Enter 鍵施放',
      sendPhone: (send: string) => `按「${send}」施放`,
    },
    /** docs/SPEC-newcomer-path.md §1.1: under the caption once a step has gone STUCK_HINT_MS without passing (not step 3). */
    stuckHint: '用鍵盤打出島嶼的名字，再按{k:空白鍵／Enter 鍵}施放。打不出英文的話，先切換成{k:英文輸入法}。',
    /**
     * docs/SPEC-mobile-playable.md §1.6: the same lines in phone mode, where they name the on-screen keys instead of
     * Space / Enter / all caps (`send` / `ult`: the keys' own labels, `phone.send` / `phone.ult`).
     */
    phone: {
      attackCap: (_send: string) => '打出{e:對手島嶼}的名字：',
      teleportCap: (_send: string) => '打出{s:空島嶼}的名字{s:傳送躲開}：',
      ultCap: (ult: string) => `{r:共鳴滿了！}按{k:「${ult}」}再打出{e:對手島嶼}的名字施放大招：`,
      stuckHint: (send: string) => `用鍵盤打出島嶼的名字，再按{k:「${send}」}施放。打不出英文的話，先切換成{k:英文輸入法}。`,
    },
  },
  settings: {
    title: '設定',
    credits: '授權與致謝',
    artCredits: '美術授權',
    audioCredits: '音效授權',
    sound: '聲音',
    /** SPEC-settings-page §1.3: the sections after 聲音. */
    game: '遊戲',
    ui: '介面',
    danger: '危險區',
    sfx: '音效',
    music: '音樂',
    musicMutedHint: '音效關閉時音樂也不會播',
    /** v2.34.6: the master volume slider (sound effects and music together). */
    volume: '音量',
    on: '開',
    off: '關',
    nextName: '預告下一個島名',
    nextNameHint: '名牌下掛一片小牌寫著它下次會換成的名字，可以先打它賭島換名',
    tutorial: '玩法教學',
    tutorialHint: '第一次按開始時的互動教學',
    tutorialAgain: '再看一次教學',
    /** docs/SPEC-gm-report-entry.md §1: write to the GM from the settings page */
    feedback: '回報問題／意見回饋',
    feedbackHint: '寫信給 GM：bug、平衡、建議都可以',
    feedbackBtn: '寫信給 GM',
    signedInWith: (providers: string) => `用 ${providers} 登入`,
    signedIn: '已登入',
    guestPlay: '以訪客身分遊玩',
    guestHint: '登入後保留名字、戰績與金幣',
  },
  account: {
    signInWith: (provider: string) => `使用 ${provider} 登入`,
    signIn: '登入',
    signInToKeep: '登入以保留戰績',
    /** docs/SPEC-newcomer-lobby-entry.md §1.1–1.2: a guest who has not finished the tutorial (nor played): likely an old player on a new browser */
    haveAccount: '已經有帳號？登入',
    linked: '登入方式',
    keepOne: '至少要保留一個登入方式',
    unlink: '解綁',
    linkProvider: (provider: string) => `＋ 綁定 ${provider}`,
    rename: '改名',
    logoutAll: '所有裝置',
    deleteWarn: '名字會釋出、戰績匿名保留，無法復原',
    deleteConfirm: '確認刪除',
    typeDelete: '請輸入 DELETE 確認',
    delete: '刪除',
    deleteAccount: '刪除帳號',
    /** `?auth=error&reason=…` */
    authReason: {
      state: '登入逾時，請再試一次',
      provider: '供應商沒有回應',
      identity_taken: '這個帳號已綁定到別的玩家',
      banned: '此帳號已停用',
    },
    unlinkFailed: '解綁失敗',
    deleteFailed: '刪除失敗',
    deleted: '帳號已刪除',
    handleSet: (handle: string) => `名字已設定為 ${handle}`,
    signInCancelled: '已取消登入',
    signInFailed: '登入失敗',
  },
  handle: {
    reason: {
      length: '長度要 2–12 字',
      chars: '只能用英文字母、數字與底線，且至少一個字母',
      reserved: '這個名字保留給系統',
      taken: '已經有人用了',
      blocked: '這個名字不能用',
      closed: '改名暫時關閉（只改大小寫可以）',
      network: '連不上伺服器',
    },
    unusable: '不能用',
    same: '這就是你現在的名字',
    ok: '✓ 可以用',
    checking: '檢查中…',
    setFailed: '設定失敗',
    pick: '取一個名字',
    rules: '2–12 字，英文字母、數字與底線（至少一個字母），全站唯一。',
  },
  profile: {
    /** spec level-stats: the line next to the level on /me. */
    stats: (hp: number, attack: number) => `生命 ${hp} · 攻擊 ${attack}`,
    /** docs/SPEC-avatar-picker.md: the avatar button's hint, the picker's title. */
    avatar: { change: '更換頭像', title: '選擇頭像' },
    /** docs/SPEC-avatar-frames.md: the picker's frame section — its title, the "no frame" cell, how a locked one is obtained, the names. */
    frame: {
      title: '頭像框',
      none: '無',
      source: { achievement: '成就解鎖', ranked: '排位賽獲得' },
      name: {
        frame_starter: '新手',
        frame_bronze: '青銅',
        frame_silver: '白銀',
        frame_gold: '黃金',
        frame_silvergold: '白金',
        frame_diamond: '鑽石',
        frame_special: '特別',
        frame_woods: '低語森林',
      } as Record<string, string>,
      /** docs/SPEC-pve-flawless.md §4: how a frame is earned, after its source (a locked one's hint; the frame's reward page). */
      how: { frame_woods: '第一章每關無傷通關' } as Record<string, string>,
      /** A source and how, in one line. */
      sourceHow: (source: string, how: string) => `${source}：${how}`,
    },
    /** docs/SPEC-pve-flawless.md §4: /me's dungeon block — the chapter's name, its stages cleared, and cleared flawless. */
    dungeon: {
      title: '副本',
      cleared: (n: number, of: number) => `通關 ${n}／${of}`,
      flawless: (n: number, of: number) => `無傷 ${n}／${of}`,
    },
    result: { win: '勝', loss: '負', draw: '平' },
    overview: '總覽',
    matches: '場數',
    winRate: '勝率',
    weapon: '武器',
    avgWpm: '平均 WPM',
    bestWpm: '最高 WPM',
    accuracy: '準確率',
    /** v2.39.3 the WPM trend chart's label (n = matches drawn). */
    trend: (n: number) => `最近 ${n} 場 WPM`,
    opponent: '對手',
    none: '還沒有對戰紀錄',
  },
  shop: {
    noCoins: '金幣不足',
    /** docs/SPEC-shop-owned-price.md §4: the item page a card opens (the buy button there is `buy` and the price). */
    item: {
      close: '關閉',
      balance: '餘額',
      equipNote: '買了會直接裝上',
      unlockAt: (level: number) => `Lv ${level} 才能買`,
      toWizard: '換裝到角色頁',
    },
    buyFailed: '購買失敗，請重試',
    equipFailedAfterBuy: '已買到，但裝備失敗：到角色頁再試一次',
    owned: '已擁有',
    short: (n: number) => `還差 ${n}`,
    /** docs/SPEC-shop.md: the sections, the level lock drawn on a card, and the card states. */
    group: { weapon: '法杖', look: '外觀造型', outfit: '服裝', fx: '特效' },
    tier: { common: '普通', rare: '精良', epic: '史詩', legendary: '傳說' },
    lookOf: (weapon: string) => `${weapon}造型`,
    skinFx: (parts: string) => `✦ 專屬特效：${parts}`,
    skinFxPart: { charge: '蓄力', cast: '揮杖', trail: '拖尾', hit: '命中' },
    skinFxSep: '、',
    outfitFxPart: { hatStars: '帽內星空', capeStars: '披風星空' },
    free: '免費取得',
    needWeapon: '需先獲得武器',
    levelLocked: '等級還不夠',
    demoNote: (coins: number) => `示範模式：什麼都還沒買、有 ${coins} 金幣，等級用拉桿調；買的東西只在這一頁，不會真的扣錢`,
    buy: '購買',
    guestHint: '按 PLAY 建立訪客帳號後就能賺金幣',
    noShop: '這個伺服器還沒有商店',
    footer: '只賣外觀與武器選項，永遠不賣數值。買到的東西會直接裝上，從下一場開始生效；換裝到「角色」頁。',
  },
  wizard: {
    equipFailed: '裝備失敗，請重試',
    preview: '預覽',
    levelHint: '玩一場就有等級',
    playForLooks: '先玩一場就能擁有外觀',
    /** docs/SPEC-shop-wizard-redo.md §4: the tabs (docs/SPEC-wizard-colors.md: 顏色, the free colours of the head, hands and eyes). */
    tab: { weapon: '法杖', hat: '帽子', body: '衣服', fx: '特效', colors: '顏色' },
    /** docs/SPEC-fx-slots.md: the 特效 tab's two rows. */
    fxRow: { teleport: '傳送', shield: '護盾' },
    /** An unowned cell's hint (a click opens the shop). */
    toShop: '還沒有，點了去商店',
    colorRow: { tone: '頭與手', eyes: '眼睛' },
    colorName: {
      tone: { default: '夜紫（預設）', ink: '墨黑', navy: '深海', forest: '森林', wine: '酒紅', cocoa: '可可', slate: '石板' },
      eyes: { default: '暖金（預設）', ice: '冰藍', jade: '翠綠', ruby: '緋紅', violet: '紫晶', snow: '月白' },
    } as Record<'tone' | 'eyes', Record<string, string>>,
    /** docs/SPEC-wizard-locker.md §3.1: `/wizard?demo`. */
    demoNote: '示範模式：所有商品都當作已擁有、Lv 35；裝備只在這一頁，不會存起來',
  },
  mail: {
    title: '信箱',
    /** docs/SPEC-mail-ops.md: `report` (the results page's flag) and `notice` (a thread the GM started) are not offered when writing. */
    category: { bug: '問題回報', balance: '平衡', idea: '建議', other: '其他', report: '檢舉', notice: 'GM 來信' },
    /** §1.5: a report thread's title (the reported seat's name in that match). */
    reportTitle: (name: string) => `檢舉：${name}`,
    categoryLabel: '類別',
    send: '送出',
    unread: '未讀',
    system: '系統',
    /** docs/SPEC-mail-ops.md §1.12 (the approved mock-up): the list's 寫信 button. */
    compose: '寫信',
    empty: '還沒有信。有 bug、平衡或建議都可以寫信給 GM。',
    /** SPEC-launch-fixes §1.5: a guest only receives — the empty list and the line in place of 寫信 / the reply box. */
    emptyGuest: '還沒有信。',
    accountRequired: '登入後才能寫信給 GM',
    /** docs/SPEC-gm-report-entry.md §2: 寫信 opened from 「回報這場對局」 */
    matchAttached: (id: string, version: string) => `會附上這場對局（編號 ${id}）與版本 v${version}`,
    status: { new: '等待回覆', answered: '已回覆', closed: '已結案' },
    player: '玩家',
    me: '我',
    /** A mail's coins (docs/SPEC-shop-wizard-redo.md §3: gems an old mail carries are claimed too, never shown). */
    claim: (coins: number) => (coins > 0 ? `領取 ${coins} 金幣` : '領取'),
    coinsState: (coins: number, claimed: boolean) => `${coins > 0 ? `${coins} 金幣 · ` : ''}${claimed ? '已領取' : '未領取'}`,
    reply: '回覆',
    /** A refused send (`mailError`). */
    error: {
      daily_limit: '今天寄太多了，明天再試',
      rate_limited: '寄太快了，等一分鐘再試',
      closed: '這封信已結案',
      claimed: '已經領過了',
      expired: '這封信已過期',
      account_required: '登入後才能寫信給 GM',
      /** docs/SPEC-mail-ops.md §1.7: a refused delete. */
      unclaimed: '還有附件沒領的信不能刪',
      open: '還沒結案的信不能刪',
      not_found: '找不到這封信',
    },
    /** The header button back to the list (the arrow stays in the component). */
    backToMail: '信箱',
    systemMail: '系統信',
    letter: '信件',
    closedNote: '這封信已結案，有新問題請再寫一封',
    claimed: (coins: number) => (coins > 0 ? `領取了 ${coins} 金幣` : '已領取'),
    /** docs/SPEC-mail-ops.md §1.6: the optional title when writing. */
    titleLabel: '標題（選填）',
    /** §1.7: the list's buttons; `n` = the attachments to claim. */
    claimAll: (n: number) => `全部領取（${n}）`,
    deleteRead: '刪除已讀',
    deleteReadNone: '沒有可以刪的信（已讀、沒有附件可領、已結案的才能刪）',
    deleted: (n: number) => `刪除了 ${n} 封信`,
    delete: '刪除',
    /** Why a letter's 刪除 is off. */
    deleteUnclaimed: '還有附件沒領',
    deleteOpen: '還沒結案的信不能刪',
    /** A system mail's end date. */
    expires: (day: string) => `${day} 到期`,
    /** §1.4: attachments. */
    coinsN: (n: number) => `${n} 金幣`,
    itemsN: (n: number) => `${n} 件`,
    giftDone: '已領',
    owned: '已擁有',
    claimedState: '已領取',
    /** What a claim (or 全部領取) gave: `got` the coins / item names, `skipped` the items already owned. */
    got: (what: string) => `領取了 ${what}`,
    skipped: (what: string) => `已擁有、略過：${what}`,
    nothing: '沒有可以領的東西',
    /** §1.5: a report's reason (the list's second line, the first message). */
    reason: { cheat: '疑似外掛', name: '名字不當', abuse: '惡意行為', other: '其他' },
  },
  /** docs/SPEC-mail-ops.md §1.5: the results page's flag and its dialog. */
  report: {
    flag: '檢舉這位玩家',
    flagDone: '已檢舉',
    title: (name: string) => `檢舉 ${name}`,
    reasonLabel: '原因',
    textLabel: (max: number) => `說明（選填，最多 ${max} 字）`,
    attached: '會附上這一場的紀錄',
    send: '送出',
    sent: '已送出。GM 會看過，信箱裡看得到這封檢舉。',
    reported: '你已經檢舉過這一場的這位玩家了。',
    dailyLimit: '今天檢舉太多次了，明天再試',
    failed: '送出失敗，請稍後再試',
    guestTitle: '檢舉需要先登入',
    guestText: '登入後才能檢舉玩家。訪客的戰績會保留到登入後的帳號。',
  },
  gm: {
    title: 'GM',
    /** docs/SPEC-mail-ops.md §1.9: the four tabs. */
    tabs: { mail: '信件', direct: '寫信給玩家', broadcasts: '系統信', log: '紀錄' },
    tab: { new: '新信', answered: '已回覆', closed: '已結案', all: '全部' },
    search: '名字、Guest_ 或帳號 id',
    allCategories: '所有分類',
    loadMore: '載入更多',
    /** The side panel of a report thread. */
    thisMatch: '這一場',
    /** docs/SPEC-gm-report-entry.md §2: a thread written from the results page's 「回報這場對局」 */
    aboutMatch: '回報的對局',
    privateRoom: '私人房',
    duration: (m: number, s: number) => `${m} 分 ${s} 秒`,
    vs: (a: string, b: string) => `${a} 對 ${b}`,
    seat: (name: string, weapon: string) => `${name}（${weapon}）`,
    reportedSeat: (human: boolean, rest: string) => `被檢舉的座位：${human ? '真人' : '機器人'} · ${rest}`,
    createdOn: (day: string) => `${day} 建立`,
    reporters: (n: number) => `近 30 天被 ${n} 個不同的人檢舉`,
    noMatch: '這一場的紀錄已經不在資料庫裡',
    others: (name: string, n: number) => `${name} 的其他來信（${n}）`,
    /** The send forms (GM-started mail, system mail). */
    directTitle: '寫信給玩家',
    broadcastNew: '發系統信',
    broadcastEdit: '修改系統信',
    lang: { 'zh-TW': '中文', en: 'English' } as Record<string, string>,
    titlePh: '標題',
    textPh: '內文',
    recipients: (max: number) => `收件人（1–${max} 個帳號）`,
    userSearch: '搜尋名字、Guest_ 或帳號 id',
    noUsers: '找不到帳號',
    coinsLabel: (max: number) => `金幣（0–${max}）`,
    itemsLabel: (max: number) => `物品（最多 ${max} 件）`,
    addItem: '＋ 加物品',
    itemSearch: '搜尋物品名稱',
    noItems: '沒有符合的物品',
    remove: (name: string) => `移除 ${name}`,
    startsAt: '開始時間（空白＝現在）',
    daysLabel: (max: number) => `保留天數（1–${max}）`,
    laterToo: '之後才建立的帳號也領得到（歡迎禮才勾）',
    eligibleNote: '預設只有發信當下已存在的帳號領得到',
    lockedNote: '已經有人領過：附件與資格不能改（要換就收回、另發一封）',
    startedNote: '已經開始，開始時間不能改',
    needLang: '標題與內文至少填一種語言，填了的語言兩個都要寫',
    needUsers: '至少選一個收件人',
    directSent: (n: number) => `已寄給 ${n} 個帳號`,
    edited: '已修改',
    save: '儲存',
    /** The broadcast list. */
    col: { title: '標題', state: '狀態', attachments: '附件', claims: '已領', expires: '期限' },
    state: { live: '生效中', expired: '已過期', recalled: '已收回' },
    scheduled: (at: string) => `預約 ${at}`,
    claimsN: (n: number) => `${n} 人`,
    edit: '修改',
    recall: '收回',
    recallConfirm: '確定收回？已領的不會追回',
    recalledDone: '已收回',
    noBroadcasts: '還沒有系統信',
    /** The audit log. */
    logTitle: '紀錄（最新 200 筆）',
    logCol: { at: '時間', gm: 'GM', action: '動作', target: '對象', detail: '內容' },
    action: { reply: '回信', close: '結案', direct: '寫信給玩家', broadcast: '發系統信', edit: '修改系統信', recall: '收回', ban: '停權', unban: '解除停權', rename: '強制改名' },
    everyone: '所有帳號',
    field: { title: '標題', text: '內文', i18n: '翻譯', startsAt: '開始時間', expiresAt: '期限', coins: '金幣', gems: '寶石', items: '物品', eligibleBefore: '資格' } as Record<string, string>,
    changed: (list: string) => `改了 ${list}`,
    noLog: '還沒有紀錄',
    /** Refused GM requests (`gmError`; anything else: the code). */
    error: {
      title: '標題要 1–60 字',
      text: '內文要 1–2000 字',
      i18n: '語言欄位不對',
      coins: '金幣要 0–500',
      items: '有物品不能附',
      days: '保留天數要 1–365',
      startsAt: '開始時間不對（最多 365 天後）',
      expiresAt: '期限不對',
      userIds: '收件人要 1–20 個',
      not_found: '找不到（帳號或信可能已經刪除）',
      claimed: '已經有人領過，附件與資格不能改',
      started: '已經開始，開始時間不能改',
      recalled: '這封已經收回了',
      guest: '訪客帳號不能停權或改名',
      gm_target: '不能對 GM 帳號或自己這樣做',
    } as Record<string, string>,
    guestId: (id: number) => `訪客 #${id}`,
    send: '發送',
    broadcastSent: '系統信已發出',
    loadFailed: '讀取失敗',
    noMail: '沒有信',
    userLine: (guest: boolean, since: string) => `${guest ? '訪客' : '正式帳號'} · 註冊 ${since}`,
    close: '結案',
    attachCoins: '附金幣',
    pick: '選一封信',
    /** SPEC-name-moderation §1.4: ban and forced rename. */
    ban: '停權',
    unban: '解除',
    rename: '強制改名',
    banDays: '停權天數',
    days: (n: number) => `${n} 天`,
    bannedUntil: (at: string) => `停權到 ${at}`,
    banConfirm: (name: string) => `確定停權 ${name}？`,
    unbanConfirm: (name: string) => `確定解除 ${name} 的停權？`,
    renameConfirm: (name: string) => `確定清掉 ${name} 的名字？對方要重新取名`,
    bannedDone: '已停權',
    unbannedDone: '已解除停權',
    renamedDone: '已清掉名字',
    wasNamed: (name: string) => `原名 ${name}`,
  },
  wordLists: {
    /** docs/SPEC-word-lists.md §1.5: the saved lists above the room's custom word list (host only). */
    mine: '我的單字表',
    pick: '選一份存好的單字表…',
    noneYet: '還沒有存好的單字表',
    option: (name: string, n: number) => `${name}（${n} 字）`,
    save: '儲存',
    saveAs: '另存新檔',
    saved: '已儲存',
    rename: '改名',
    delete: '刪除',
    share: '分享',
    shareCode: '分享碼',
    stopShare: '關閉分享',
    copy: '複製分享碼',
    copied: '已複製',
    shareHint: '拿到碼的正式帳號可以匯入一份副本',
    importLabel: '輸入分享碼',
    import: '匯入',
    guestHint: '登入正式帳號後可以把單字表存起來、用分享碼傳給別人',
    newTitle: '儲存單字表',
    renameTitle: '單字表改名',
    nameLabel: '名稱',
    namePlaceholder: '例如：第三課',
    deleteTitle: '刪除單字表？',
    deleteBody: (name: string) => `刪除「${name}」之後不能復原；已經用分享碼匯入的人手上的副本不受影響。`,
    nothingToSave: '文字框裡沒有可以存的單字',
    error: {
      word_lists_full: (max: number) => `已經存了 ${max} 份，先刪掉一份再存`,
      not_found: '找不到這個分享碼（可能已經關閉）',
      rate_limited: '太頻繁了，等一分鐘再試',
      invalid: '名稱或單字不合法',
      guest: '登入正式帳號後才能儲存',
      failed: '沒有成功，請稍後再試',
    },
  },
  /** docs/SPEC-pve-m2-stage1.md §4.7, §5: what a player sees in the dungeon (the /dungeon page's dev controls stay English). */
  dungeon: {
    stage: {
      'woods-1': {
        chapter: '低語森林',
        name: '林緣',
        line1: '這裡的定錨法陣熄了，苔靈在樹影之間遊蕩。',
        line2: '把牠們身上壞掉的銘文一一校正，再重啟法陣。',
      },
      // docs/SPEC-pve-stage2.md §7 (draft, until the owner and the co-writer have read it)
      'woods-2': {
        chapter: '低語森林',
        name: '孢子窪',
        line1: '窪地裡的霧是孢子，花在霧裡紮了根。',
        line2: '別在同一座法陣上站太久；聽見蹄聲，就看地上的線。',
      },
      // docs/SPEC-pve-stage3.md §7 (draft, until the owner and the co-writer have read it); line1: docs/SPEC-pve-launch.md §3
      'woods-3': {
        chapter: '低語森林',
        name: '鹿徑',
        line1: '四條獸徑在這裡交會，蹄印一層疊著一層。',
        line2: '蹄聲不只來自一個方向；先看清楚地上的線，再決定站哪裡。',
      },
    },
    monster: { mossling: '苔靈', stump: '樹樁獸', bloom: '孢子花', stag: '大角鹿' },
    /** The banner when a wave starts (the boss wave shows the monster's name instead; a stage with no boss, every wave this: model.ts waveBanner). */
    wave: (n: number) => `第 ${n} 波`,
    inscriptionHint: '刻寫銘文，重啟法陣',
    /** The result card (§3.3). */
    cleared: '通關',
    failed: '失敗',
    time: '時間',
    accuracy: '準確率',
    wpm: 'WPM',
    dmgTaken: '受到的傷害',
    again: '再來一次',
    /** docs/SPEC-pve-flawless.md §4: the result card's headline on a flawless clear, its first time's coin line, the hint after a clear that lost HP. */
    flawless: '無傷通關',
    flawlessCoins: '首次無傷',
    hurtHint: (n: number) => `這場掉了 ${n} 點血，無傷還沒拿到`,
  },
  /**
   * docs/SPEC-pve-entrance.md §1.4, §1.5: the player's way into the dungeon — a chapter's map (/chapter/<chapter>), a stage's 備戰室
   * (/chapter/<chapter>/<number>) and the run page (/run) with its result card. Stage and monster names are `dungeon` above.
   */
  chapter: {
    /** The mode's name in the top band. */
    mode: '副本',
    /** The map's way back (the lobby) and the 備戰室's (the map). */
    backToLobby: '回大廳',
    toMap: '回地圖',
    /** The map's line under the chapter's name. */
    mapHint: '點亮著的節點進關',
    /** A node's stage number (the unlock order). */
    stageNo: (n: number) => `第 ${n} 關`,
    nodeCleared: '已通關',
    /** docs/SPEC-pve-flawless.md §4: the map node's seal (its label), the 備戰室's seal slot (its row, done / not yet, the hint). */
    nodeFlawless: '無傷通關',
    flawless: '無傷',
    flawlessDone: '已達成',
    flawlessNot: '未達成',
    flawlessTip: (coins: number, frame: string) => `全程不掉血通關。第一次 +${coins} 魔力碎片；第一章每關都做到，得到「${frame}」頭像框`,
    nodeSoon: '敬請期待',
    /** The 備戰室: the shared wizard block (§1.4: the loadout is the staff held now). */
    loadout: '配置',
    staffSlot: '法杖',
    changeOutfit: '換裝',
    /** The stage panel. */
    firstClear: '首通獎勵',
    claimed: '已領',
    clears: '通關次數',
    best: '最快時間',
    monsters: '會遇到的怪',
    waves: (n: number) => `${n} 波`,
    xp: (n: number) => `${n} 經驗`,
    /** §1.4: in phone mode, where START would be (no run on a phone). */
    needKeyboard: '需要鍵盤',
    entering: '進關中…',
    /** /run (§1.5): the leave key and its dialog (leaving = giving the run up, §1.8). */
    leave: '離開',
    leaveTitle: '放棄這一場？',
    leaveBody: '離開就是放棄：這一場不給經驗與魔力碎片，也不算失敗。',
    leaveStay: '繼續打',
    leaveConfirm: '放棄離開',
    leaving: '離開中…',
    waveOf: (n: number, of: number) => `第 ${n} / ${of} 波`,
    reconnecting: '重新連線中…',
    /** The result card (§1.5): an aborted run (the server restarted), the first-clear mark, the two keys. */
    aborted: '這場不計',
    firstClearMark: '首次通關',
    again: '再打一次',
  },
  /** docs/SPEC-pve-grimoire.md §4: the book of the words typed right in the dungeon (/grimoire, the map's key, the result card's block). */
  grimoire: {
    name: '魔導書',
    /** `n／of` (numbers already formatted): the book's proficiency points, a letter's page／pages, a word bar's label. */
    of: (n: string, of: string) => `${n}／${of}`,
    /** The left page: its heading, the line under the big bar (words met, words full), the line under the letters. */
    index: '熟練度',
    metWords: (n: string, of: string) => `遇過 ${n}／${of} 個字`,
    fullWords: (n: string) => `練滿 ${n} 個字`,
    hint: (full: number) => `在副本裡打對一個怪或法陣的名字，那個字的熟練度加一，加到 ${full} 就練滿。`,
    /** The right page's header (a letter's words met, words full); a letter with no word held yet; the page arrows' names. */
    met: (n: string, of: string) => `遇過 ${n}／${of}`,
    full: (n: string) => `練滿 ${n}`,
    empty: '這個字母開頭的字還沒遇過。',
    prev: '上一頁',
    next: '下一頁',
    /** The result card's block: its first line's label (then +gained, the book's percent), its second line. */
    gain: '魔導書熟練度',
    fresh: (n: string) => `新字 ${n} 個`,
    filled: (n: string) => `練滿 ${n} 個`,
    retry: '再試一次',
    /** docs/SPEC-pve-run-polish.md §4: the ✕ on the book lying over the chapter map. */
    close: '關閉',
  },
} as const;

/** A dictionary value with its literal type widened (strings → string, functions keep their parameters). */
type Widen<T> = T extends string ? string : T extends (...args: infer A) => string ? (...args: A) => string : { readonly [K in keyof T]: Widen<T[K]> };

/** The shape every locale's dictionary has (derived from `zhTW`). */
export type Dict = Widen<typeof zhTW>;
