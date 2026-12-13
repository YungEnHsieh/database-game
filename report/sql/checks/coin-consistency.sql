-- 報告 3.5：金幣餘額 = 流水帳總和（應回傳 0 列）
SELECT u.id, u.coins, COALESCE(SUM(l.delta), 0) AS ledger
FROM users u LEFT JOIN coin_ledger l ON l.user_id = u.id
GROUP BY u.id
HAVING u.coins <> COALESCE(SUM(l.delta), 0);
