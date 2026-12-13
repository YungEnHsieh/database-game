-- 報告 3.2：戰績頁「各武器表現」（:user = 帳號 id；執行工具預設帶入對局最多的帳號）
SELECT mp.weapon, COUNT(*) AS matches,
       COALESCE(SUM(mp.result = 'win' AND mp.left_early = 0), 0) AS wins,
       round(AVG(mp.wpm), 1) AS avg_wpm
FROM match_players mp JOIN matches m ON m.id = mp.match_id
WHERE mp.user_id = :user AND m.private = 0
GROUP BY mp.weapon;
