SELECT c.feed_id, c.trip_uid, c.seq, c.stop_uid AS uid, 'call is not at a station' AS problem
FROM call c
JOIN stop s USING (feed_id, stop_uid)
WHERE s.level <> 'station'
UNION ALL
SELECT p.feed_id, p.trip_uid, p.seq, p.platform_uid, 'platform belongs to another station'
FROM call_platform p
JOIN call c USING (feed_id, trip_uid, seq)
JOIN stop s ON s.feed_id = p.feed_id AND s.stop_uid = p.platform_uid
WHERE s.parent_uid IS DISTINCT FROM c.stop_uid
ORDER BY feed_id, trip_uid, seq;
