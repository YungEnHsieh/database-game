/**
 * docs/SPEC-seo-zh.md §2: the Chinese home page `/zh-tw/`, made at build time from dist/index.html (vite.config.ts,
 * plugin `zh-home`). Each entry pairs the English text index.html has now (`en`, matched exactly: change index.html and
 * the build fails until this file follows) with the text the Chinese page gets (`zh`).
 *
 * Outside src/ on purpose: the copy is Chinese written into a build input, not interface text (`npm run i18n:check` scans
 * src/ only). Content rules: docs/SPEC-seo-basics.md 〈內容規矩〉 — facts from docs/RULES.md, no balance numbers, no bots,
 * no payments.
 */

export const ZH_URL = 'https://typewizard.games/zh-tw/';

export interface Pair {
  en: string;
  zh: string;
}

export const ZH_HOME = {
  /** owner's decision: short, no pile of keywords */
  title: { en: 'TypeWizard — Free Online Typing Game | Real-Time Typing Duels', zh: 'TypeWizard|打字遊戲、即時對戰' },
  description: {
    en: 'Spell It Out! A real-time typing duel between wizards on floating islands: type an island\'s name to cast, teleport or shield. Free in your browser.',
    zh: '打出島上的英文單字就是施法：射擊、傳送、開護盾。兩個巫師在浮島上即時對決的免費英文打字遊戲，打開瀏覽器就能玩，還能開房間跟朋友對打。',
  },
  ogTitle: { en: 'TypeWizard — Spell It Out!', zh: 'TypeWizard|英文打字對戰遊戲' },
  ogDescription: {
    en: 'Type. Cast. Duel. A real-time typing duel between wizards on floating islands. Free in your browser.',
    zh: '打字、施法、對決。兩個巫師在浮島上即時對決的英文打字遊戲，打開瀏覽器就能免費玩。',
  },
  ogImageAlt: {
    en: 'TypeWizard: a purple-robed and a red-robed wizard duel across floating islands.',
    zh: 'TypeWizard：浮空島上，紫袍與紅袍兩位巫師揮動法杖對決',
  },
  twitterTitle: { en: 'TypeWizard — Spell It Out!', zh: 'TypeWizard|英文打字對戰遊戲' },
  twitterDescription: {
    en: 'Type. Cast. Duel. A real-time typing duel between wizards on floating islands.',
    zh: '打字、施法、對決。兩個巫師在浮島上即時對決的英文打字遊戲。',
  },
  /** the VideoGame JSON-LD's description */
  ldDescription: {
    en: "A free online typing game: real-time typing duels between wizards on floating islands. Type an island's name to shoot, teleport or shield. Plays in your browser.",
    zh: '免費的線上英文打字遊戲：兩個巫師在浮島上即時打字對決。打出島的名字就能射擊、傳送或開護盾，在瀏覽器裡就能玩。',
  },
} satisfies Record<string, Pair>;

/**
 * The whole `<main id="about">` block of the Chinese page (the page readers without JavaScript and crawlers see).
 * `enSha256`: the SHA-256 of index.html's English block as it is now; when the English changes the build fails, so the
 * Chinese is looked at again (then put the new hash here: the build's error prints it).
 */
export const ZH_ABOUT = {
  enSha256: 'f6cf8018f874cb74225e95c5bd3650612d56ef21044686f1d371f84f36af4d42',
  html: `<main id="about">
      <div>
        <h1>TypeWizard｜免費線上英文打字遊戲・多人即時對戰</h1>
        <noscript><p><strong>TypeWizard 在瀏覽器裡執行，需要 JavaScript。請開啟 JavaScript 後重新整理這一頁就能玩。</strong></p></noscript>
        <p>TypeWizard 是一款結合英文打字與即時策略對戰的多人線上遊戲。玩家將化身為巫師，在浮島之間展開魔法對決。每座浮島皆對應一個英文單字，玩家可透過輸入單字施放魔法、傳送至其他浮島，或啟動護盾抵擋攻擊。單字會在每次使用後即時更新，考驗玩家的打字速度、準確度、反應能力與戰術判斷。</p>
        <p>成功命中對手、閃避攻擊或抵擋傷害皆可累積怒氣值。當怒氣值達到上限時，玩家可透過全大寫輸入指定單字，施放專屬於法杖的終極技能。遊戲提供多種具有不同攻擊機制與技能特色的法杖，玩家可依照自身的戰鬥風格選擇武器，並透過對戰獲得金幣，解鎖個人化的巫師造型。</p>
        <p>TypeWizard 完全免費，無須下載或註冊，即可透過瀏覽器開始遊戲。玩家也可使用 Google 或 Discord 帳號登入，跨裝置保留個人資料與對戰紀錄。遊戲支援私人房間，讓玩家與朋友、同學進行專屬對戰，並內建高中英文 7,000 單字表（Level 1–6），可依程度選擇單字範圍，亦支援自訂單字表，滿足英文打字練習、單字學習及考試準備等不同需求。遊戲支援電腦與行動裝置，建議使用實體鍵盤以獲得最佳對戰體驗。</p>
        <p><a href="/how-to-play.html">玩法說明（英文）</a> · <a href="/faq.html">常見問題（英文）</a> · <a href="/privacy.html">隱私權政策</a> · <a href="/terms.html">服務條款</a></p>
      </div>
    </main>`,
};
