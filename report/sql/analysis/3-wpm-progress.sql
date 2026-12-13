-- 報告 3.3 ③：玩家打得越多是否越快（只看至少 50 場有效對局的玩家）
WITH seq AS (
  SELECT mp.user_id, mp.wpm,
         row_number() OVER (PARTITION BY mp.user_id ORDER BY m.ended_at) AS nth
  FROM match_players mp JOIN matches m ON m.id = mp.match_id
  WHERE mp.human = 1 AND mp.user_id IS NOT NULL AND m.private = 0
    AND m.word_list NOT LIKE 'guide%' AND mp.wpm IS NOT NULL
    AND mp.keystrokes >= 30)                      -- 排除幾乎沒有打字的對局
SELECT CASE WHEN nth <= 5 THEN '1-5' WHEN nth <= 20 THEN '6-20'
            WHEN nth <= 50 THEN '21-50' WHEN nth <= 100 THEN '51-100'
            ELSE '101+' END AS games_played,
       count(DISTINCT user_id) AS players, count(*) AS games,
       round(avg(wpm), 1) AS avg_wpm
FROM seq
WHERE user_id IN (SELECT user_id FROM seq GROUP BY user_id HAVING count(*) >= 50)
GROUP BY games_played ORDER BY min(nth);
