/**
 * docs/SPEC-invite-page.md §1.8: the invite page's text (/invite/), its own dictionary so the page does not load the game's
 * (zh-TW.ts / en.ts). zh-TW is the base; invite.en.ts follows its type. Draft copy: edit here, never in the components.
 */
export const inviteZhTW = {
  /** The page's <title> once the app runs (the static <head> in invite/index.html carries the zh copy for crawlers). */
  pageTitle: 'TypeWizard｜來自魔法世界的邀請函',
  langLabel: '語言',
  sealed: {
    hint: '你收到了一封魔法邀請函',
    /** under the envelope: the envelope itself is the open button */
    tap: '點一下信封，拆開邀請函',
    envelopeLabel: '魔法邀請函信封，按下拆開',
  },
  /**
   * The copy's stance (the owner, 2026-12-03): TypeWizard is a real-time strategy duel whose core mechanic is English
   * typing, not a typing drill with game elements on top. Lead with the play; learning comes with it.
   */
  header: {
    title: '魔法邀請函',
    tagline: 'Every word is a spell.',
  },
  body: {
    greeting: '親愛的巫師：',
    paragraphs: [
      '在浮空島的世界中，每一個單字都是一道魔法，而你的鍵盤，就是你的法杖。',
      'TypeWizard 是一款以打字為核心玩法的即時多人魔法對戰遊戲。在這裡，打字不只是練習，而是你施展魔法的方式：打出浮空島上的單字，就能傳送、攻擊、開盾甚至扭轉戰局。',
      '你的魔法旅程，正等著你啟程。',
    ],
  },
  /** `​` in a desc: where a wide-layout line may break (it breaks Chinese only at punctuation there, invite.css) */
  features: {
    heading: '探索魔法世界',
    words: { title: '單字即魔法', desc: '輸入英文單字即可傳送、攻擊與防禦，打字本身就是遊戲操作。' },
    duel: { title: '速度與策略的對決', desc: '在即時魔法對戰中，憑藉打字速度、準確度與​戰術判斷左右戰局。' },
    world: { title: '成就你的巫師之路', desc: '解鎖法杖、挑戰更高段位，在雲海之上的​魔法世界中​不斷成長。' },
  },
  play: {
    label: '開啟魔法旅程',
    sub: '免費遊玩・無需下載',
  },
  about: {
    heading: '魔法的起點',
    paragraphs: [
      '如果打字本身就是施法，學習是否也能成為一場精彩的遊戲？',
      '這就是 TypeWizard 的起點。',
      '我們希望打破學習與遊戲之間的界線，讓學習不再是遊戲之外的任務，而是遊戲體驗不可分割的一部分。',
    ],
  },
  contact: {
    heading: '聯絡我們',
    note: '歡迎遊戲回饋、教育應用、媒體採訪及合作邀約。',
    email: 'Email',
    website: '官方網站',
    social: '社群',
  },
  share: {
    heading: '分享邀請函',
    copy: '複製連結',
    native: '分享信件',
    qr: 'QR Code',
    copied: '已複製網址！',
    copyFailed: '無法自動複製，請手動選取下方網址。',
    dialogTitle: '分享這封邀請函',
    qrAlt: '邀請函網址的 QR Code',
    urlLabel: '邀請函網址',
    close: '關閉',
    shareTitle: 'TypeWizard｜來自魔法世界的邀請函',
    shareText: '你的鍵盤，就是你的法杖。來看看這封魔法邀請函：',
  },
  closing: {
    regards: '期待與你在浮空島相見',
    signature: 'The TypeWizard Development Team',
  },
  reseal: '重新封信',
};

export type InviteDict = typeof inviteZhTW;

/** The language switch: each language named in itself, never translated. */
export const INVITE_LOCALE_NAMES = { 'zh-TW': '繁體中文', en: 'English' } as const;
