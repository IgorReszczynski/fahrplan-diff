WITH part AS (
  SELECT
    m.comparison_id, m.match_id, m.day_group_id, m.method, 'old' AS side, c.old_feed_id AS feed_id,
    m.old_uid AS trip_uid, m.old_from_seq AS from_seq
  FROM trip_match m
  JOIN comparison c USING (comparison_id)
  WHERE m.old_uid IS NOT NULL
  UNION ALL
  SELECT m.comparison_id, m.match_id, m.day_group_id, m.method, 'new', c.new_feed_id, m.new_uid, m.new_from_seq
  FROM trip_match m
  JOIN comparison c USING (comparison_id)
  WHERE m.new_uid IS NOT NULL
),
start AS (
  SELECT
    p.*, k.dep_s,
    CASE p.side WHEN 'old' THEN s.new_uid ELSE coalesce(q.parent_uid, q.stop_uid) END AS station
  FROM part p
  JOIN call k ON k.feed_id = p.feed_id AND k.trip_uid = p.trip_uid AND k.seq = p.from_seq
  JOIN stop q ON q.feed_id = k.feed_id AND q.stop_uid = k.stop_uid
  LEFT JOIN stop_match s ON p.side = 'old' AND s.comparison_id = p.comparison_id AND s.old_uid = coalesce(q.parent_uid, q.stop_uid)
)
SELECT DISTINCT p.comparison_id, p.match_id, 'interval_matched_like_a_single_trip' AS problem
FROM part p
JOIN trip_frequency f USING (feed_id, trip_uid)
WHERE p.method NOT IN ('interval', 'interval_in_one_feed')
UNION ALL
SELECT DISTINCT single.comparison_id, single.match_id, 'single_trip_that_the_other_file_writes_as_an_interval'
FROM start single
JOIN start interval_start
  ON interval_start.comparison_id = single.comparison_id AND interval_start.day_group_id = single.day_group_id
  AND interval_start.side <> single.side AND interval_start.station = single.station
JOIN trip_frequency f ON f.feed_id = interval_start.feed_id AND f.trip_uid = interval_start.trip_uid
WHERE single.method = 'unmatched' AND single.dep_s >= f.start_s AND single.dep_s < f.end_s
ORDER BY ALL;
