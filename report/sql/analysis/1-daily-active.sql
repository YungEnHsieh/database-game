-- 報告 3.3 ①：每日活躍玩家（台灣時間）、對局數、當天新建立的帳號數
WITH real AS (SELECT id FROM users
              WHERE handle IS NULL OR handle NOT LIKE 'test\_%' ESCAPE '\'),
play AS (
  SELECT date(m.started_at, '+8 hours') AS day, mp.user_id, m.id
  FROM matches m JOIN match_players mp ON mp.match_id = m.id
  WHERE mp.human = 1 AND mp.user_id IN (SELECT id FROM real))
SELECT day, count(DISTINCT user_id) AS dau, count(DISTINCT id) AS matches,
       (SELECT count(*) FROM users u
        WHERE u.id IN (SELECT id FROM real)
          AND date(u.created_at, '+8 hours') = p.day) AS new_accounts
FROM play p
GROUP BY day ORDER BY day DESC LIMIT 14;
