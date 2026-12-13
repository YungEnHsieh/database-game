-- 報告 3.3 ②：各武器的勝率與打字速度（公開對戰、真人、不含教學局與中途離開）
SELECT mp.weapon, count(*) AS games,
       round(100.0 * avg(mp.result = 'win'), 1) AS win_pct,
       round(avg(mp.wpm), 1) AS avg_wpm,
       round(100 * avg(mp.accuracy), 1) AS acc_pct
FROM match_players mp JOIN matches m ON m.id = mp.match_id
WHERE mp.human = 1 AND m.private = 0 AND m.mode = 'duel'
  AND m.word_list NOT LIKE 'guide%' AND mp.left_early = 0
GROUP BY mp.weapon ORDER BY games DESC;
