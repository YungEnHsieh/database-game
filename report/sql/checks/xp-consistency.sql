-- 報告 3.4.2：經驗值一致性檢查（應回傳 0 列）
SELECT u.id, u.xp
FROM users u
WHERE u.deleted_at IS NULL
  AND u.xp <> COALESCE((SELECT SUM(mp.xp_gain) FROM match_players mp
                        WHERE mp.user_id = u.id), 0)
             + COALESCE((SELECT SUM(dr.xp_gain) FROM dungeon_runs dr
                        WHERE dr.user_id = u.id), 0);
