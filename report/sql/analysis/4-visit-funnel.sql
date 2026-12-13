-- 報告 3.3 ④：造訪漏斗（不重複瀏覽器）：進站 → 載入完成 → 點開場 → 按開始
SELECT kind, count(DISTINCT client_hash) AS browsers,
       count(DISTINCT CASE WHEN is_new = 1 THEN client_hash END) AS new_browsers
FROM visit_events
GROUP BY kind
ORDER BY CASE kind WHEN 'land' THEN 1 WHEN 'ready' THEN 2
                   WHEN 'enter' THEN 3 ELSE 4 END;
