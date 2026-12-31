WITH called AS (
  SELECT feed_id, trip_uid, list(stop_uid ORDER BY seq) AS stops
  FROM call
  GROUP BY feed_id, trip_uid
)
SELECT t.feed_id, t.trip_uid, c.stops AS called, p.stop_sequence AS expected
FROM trip t
JOIN pattern p USING (feed_id, pattern_uid)
LEFT JOIN called c USING (feed_id, trip_uid)
WHERE c.stops IS DISTINCT FROM p.stop_sequence
ORDER BY t.feed_id, t.trip_uid;
