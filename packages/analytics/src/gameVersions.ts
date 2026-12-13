/**
 * What changed in each game version the 遊戲版本 tab keeps a run of, shown under the run's name (a version with no entry shows
 * nothing). Interface text lives in analytics, like setups.ts.
 */
export const GAME_VERSION_NOTES: Readonly<Record<string, string>> = {
  '2.37.1': '藤杖重做：藤平常沈睡、大招扎根才喚醒；藤杖沒有怒氣；大寫打自己的島＝對自己放大招',
  '2.38.1': '雷杖大招改成標記，2 秒後落雷（打到被標記的人，不管他在哪座島）',
  '2.39.3': '藤杖第三版：怒氣與播種大招回來；同一座島站滿 1.5 秒藤自動醒；被藤咬會回怒',
  '2.40.1': '數值 ×10（生命 1500、威力 × 攻擊）、經驗模型重做（上限 Lv35）、等級能力（生命每級 +2、攻擊每 10 級 +1）；金幣亮點、商店改版',
  '2.41.0': '怒氣改成技術的回報：命中 +17、反應閃避 +11、擋普攻 +8／擋大招 +19、打錯 −6；被打、種子、藤咬不給、不衰減；滿怒保留 9 秒後掉到 83',
};
