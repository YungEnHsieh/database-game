-- 報告 3.2：戰績頁「最近對局」（走 match_players_user 索引）
SELECT m.ended_at, m.mode, m.duration_ms, mp.weapon, mp.result,
       mp.left_early, mp.wpm, mp.accuracy, mp.xp_gain
FROM match_players mp JOIN matches m ON m.id = mp.match_id
WHERE mp.user_id = :user AND m.private = 0
ORDER BY m.ended_at DESC, m.rowid DESC
LIMIT 40;
