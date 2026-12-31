SELECT s.feed_id, s.stop_uid, s.parent_uid, p.level AS parent_level, p.parent_uid AS grandparent_uid
FROM stop s
JOIN stop p ON p.feed_id = s.feed_id AND p.stop_uid = s.parent_uid
WHERE p.level <> 'station' OR p.parent_uid IS NOT NULL
ORDER BY s.feed_id, s.stop_uid;
