-- 報告 3.3 ⑥：金幣的來源與去向
SELECT kind, count(*) AS rows, sum(delta) AS total, count(DISTINCT user_id) AS users
FROM coin_ledger
GROUP BY kind ORDER BY total DESC;
