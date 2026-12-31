WITH ends AS (
  SELECT feed_id, trip_uid, min(seq) AS first_seq, max(seq) AS last_seq
  FROM call
  GROUP BY feed_id, trip_uid
)
SELECT k.feed_id, k.from_trip_uid, k.to_trip_uid, k.at_stop_uid
FROM trip_link k
JOIN ends a ON a.feed_id = k.feed_id AND a.trip_uid = k.from_trip_uid
JOIN ends b ON b.feed_id = k.feed_id AND b.trip_uid = k.to_trip_uid
JOIN call x ON x.feed_id = k.feed_id AND x.trip_uid = k.from_trip_uid AND x.seq = a.last_seq
JOIN call y ON y.feed_id = k.feed_id AND y.trip_uid = k.to_trip_uid AND y.seq = b.first_seq
WHERE x.can_board AND y.can_board
ORDER BY k.feed_id, k.from_trip_uid, k.to_trip_uid;
