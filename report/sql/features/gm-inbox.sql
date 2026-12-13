-- 報告 3.2：GM 查詢來信（第一頁；之後的頁以上一頁最後一筆的 (updated_at, id) 為起點，多取一筆判斷有沒有下一頁）
SELECT t.id, t.category, t.status, t.updated_at, u.id AS uid, u.kind, u.handle,
       (SELECT COUNT(*) FROM mail_messages m
        WHERE m.thread_id = t.id AND m.sender = 'player' AND m.read_at IS NULL) AS unread
FROM mail_threads t JOIN users u ON u.id = t.user_id
WHERE t.kind <> 'broadcast'
ORDER BY t.updated_at DESC, t.id DESC
LIMIT 51;
