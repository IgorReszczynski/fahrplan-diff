WITH last_call AS (
  SELECT feed_id, trip_uid, max(seq) AS seq
  FROM call
  GROUP BY feed_id, trip_uid
),
continued AS (
  SELECT k.feed_id, k.from_trip_uid AS trip_uid, k.at_stop_uid AS stop_uid, d.date
  FROM trip_link k
  JOIN service_day d USING (feed_id, service_uid)
)
SELECT c.feed_id, c.trip_uid, c.seq, count(d.date) AS dates_without_continuation
FROM call c
JOIN last_call USING (feed_id, trip_uid, seq)
JOIN trip t USING (feed_id, trip_uid)
LEFT JOIN service_day d ON d.feed_id = t.feed_id AND d.service_uid = t.service_uid
WHERE c.can_board
  AND NOT EXISTS (
    SELECT 1
    FROM continued n
    WHERE n.feed_id = c.feed_id AND n.trip_uid = c.trip_uid AND n.stop_uid = c.stop_uid AND n.date = d.date
  )
GROUP BY c.feed_id, c.trip_uid, c.seq
ORDER BY c.feed_id, c.trip_uid;
