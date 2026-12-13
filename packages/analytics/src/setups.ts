/**
 * What the report's 機器人 tab looks at, and what its run buttons simulate (spec v2.33.5 §5, v2.33.6): the bot profiles of
 * shared/src/profiles/ (one class per profile) that are marked for the report. Every sim run and likeness result records the
 * profile it was run with (`SETUP`); older runs count as their profile's.
 */
import { reportProfiles } from '@typewizard/shared';

export interface Setup {
  id: string;
  /** Short: pickers, lists, table columns. */
  label: string;
  /** What it is, shown next to the picker. */
  desc?: string;
  /** The bot profile. */
  profile: string;
  /** Side B's profile (a two-profile run: no likeness score of its own). None of the report's set-ups has one now. */
  profileB?: string;
}

/**
 * What the report calls each profile (v2.33: kept out of shared, which holds no interface text). v2.35.0: a bot that was live is
 * named by the version it became live in (v0.1 / v0.2 before).
 */
const NAMES: Record<string, { label: string; desc: string }> = {
  human: { label: 'v2.10', desc: 'v2.10 到 v2.33.3 線上的機器人（規則大腦，有冰霜連鎖）' },
  humannc: { label: '舊正式版 無冰霜連鎖', desc: '舊正式版只拿掉冰霜連鎖' },
  human2: { label: 'human2', desc: '校準過的身體 + 用真人的決策資料擬合的大腦（沒有冰霜連鎖）' },
  human2x: { label: 'v2.33.4', desc: 'v2.33.4 到 v2.41.2 線上的機器人：校準過的身體 + 只用 v2.31 以後的真人資料、每位玩家分開擬合截距的決策模型' },
  human3: { label: 'v2.41.3', desc: 'v2.41.3 到 v2.58.0 線上的機器人：像真人調整的身體 + 看完整盤面（血量、扎根、威脅、上一個動作、燃燒…）的決策模型與傳送選島，交叉驗證選特徵（docs/SPEC-bot-human3.md）' },
  dodger: { label: 'dodger（試驗）', desc: 'v2.41.3 正式版的打字，加上最會躲的防守：每發都看到、反應 150–300 ms、從不放著不管，字打完再傳送躲；被雷杖大招鎖定就立刻丟字開護盾（docs/SPEC-bot-dodger.md）' },
  optimal: { label: 'optimal', desc: '全知、最快、一定反應的舊機器人（測試用）' },
  human4: { label: 'v2.59.0', desc: 'v2.59.0 起線上的機器人：human3r 的大腦（傳送、開盾的校準重調）加上真人的節奏：開盾、傳送的字先打好按住，等對手射了（或落地）才送；主動換島、開盾前多想一下；落地後看一下；偶爾在傳送詠唱中先打下一個字（docs/SPEC-bot-human4.md）。同速對 human3 約 40%（弱約 70 rating，用 BOT_RATING_SHIFT 對齊）' },
};

/** The report's set-ups: one per profile in the report. */
export function setups(): Setup[] {
  return reportProfiles().map((p) => ({ id: p.id, label: NAMES[p.id]?.label ?? p.id, desc: NAMES[p.id]?.desc ?? '', profile: p.id }));
}

/** The environment a run of `s` needs (balance.ts, likeness.ts read these). */
export function setupEnv(s: Setup): Record<string, string> {
  const env: Record<string, string> = { SETUP: s.id, BOT_PROFILE: s.profile, SIM_NOTE: s.label };
  if (s.profileB) env.BOT_PROFILE_B = s.profileB;
  return env;
}
