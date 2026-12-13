-- 報告 3.2：GM 稽核紀錄（每個 GM 操作都和它的寫入在同一個交易中留下一列）
SELECT id, gm_id, action, thread_id, message_id, target_user, coins, fields, at
FROM gm_actions ORDER BY at DESC LIMIT 20;
