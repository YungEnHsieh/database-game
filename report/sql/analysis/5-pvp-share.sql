-- 報告 3.3 ⑤：各類對局中雙方都是真人的比例
SELECT CASE WHEN ranked = 1 THEN 'ranked' WHEN private = 1 THEN 'private'
            ELSE 'normal' END AS kind,
       count(*) AS matches, sum(humans >= 2) AS pvp,
       round(100.0 * avg(humans >= 2), 1) AS pvp_pct,
       round(avg(duration_ms) / 1000.0, 1) AS avg_sec
FROM matches WHERE mode = 'duel'
GROUP BY kind;
