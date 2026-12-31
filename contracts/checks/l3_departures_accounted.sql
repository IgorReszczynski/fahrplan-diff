WITH side AS (
  SELECT comparison_id, 'old' AS side, old_feed_id AS feed_id FROM comparison
  UNION ALL
  SELECT comparison_id, 'new', new_feed_id FROM comparison
),
listed AS (
  SELECT comparison_id, scope_id, day_group_id, 'old' AS side, old_date AS date FROM date_pair WHERE day_group_id IS NOT NULL
  UNION ALL
  SELECT comparison_id, scope_id, day_group_id, 'new', new_date FROM date_pair WHERE day_group_id IS NOT NULL
),
active AS (
  SELECT DISTINCT listed.comparison_id, listed.side, side.feed_id, listed.day_group_id, t.trip_uid
  FROM listed
  JOIN side USING (comparison_id, side)
  JOIN scope_line l ON l.comparison_id = listed.comparison_id AND l.side = listed.side AND l.scope_id = listed.scope_id
  JOIN pattern p ON p.feed_id = side.feed_id AND p.line_uid = l.line_uid
  JOIN trip t ON t.feed_id = p.feed_id AND t.pattern_uid = p.pattern_uid
  JOIN service_day d ON d.feed_id = t.feed_id AND d.service_uid = t.service_uid AND d.date = listed.date
),
departure AS (
  SELECT a.comparison_id, a.side, a.day_group_id, a.trip_uid, c.seq
  FROM active a
  JOIN call c USING (feed_id, trip_uid)
  QUALIFY c.seq < max(c.seq) OVER (PARTITION BY a.comparison_id, a.side, a.day_group_id, a.trip_uid)
),
part AS (
  SELECT comparison_id, 'old' AS side, day_group_id, match_id, old_uid AS trip_uid, old_from_seq AS from_seq, old_to_seq AS to_seq
  FROM trip_match WHERE old_uid IS NOT NULL
  UNION ALL
  SELECT comparison_id, 'new', day_group_id, match_id, new_uid, new_from_seq, new_to_seq
  FROM trip_match WHERE new_uid IS NOT NULL
)
SELECT
  d.comparison_id, d.side, d.day_group_id, d.trip_uid, d.seq, count(p.match_id) AS times_listed,
  CASE WHEN count(p.match_id) = 0 THEN 'departure_not_listed' ELSE 'departure_counted_twice' END AS problem
FROM departure d
LEFT JOIN part p
  ON p.comparison_id = d.comparison_id AND p.side = d.side AND p.day_group_id = d.day_group_id
  AND p.trip_uid = d.trip_uid AND d.seq >= p.from_seq AND d.seq < p.to_seq
GROUP BY d.comparison_id, d.side, d.day_group_id, d.trip_uid, d.seq
HAVING count(p.match_id) <> 1
UNION ALL
SELECT p.comparison_id, p.side, p.day_group_id, p.trip_uid, NULL, 1, 'trip_does_not_run_then'
FROM part p
ANTI JOIN active a USING (comparison_id, side, day_group_id, trip_uid)
ORDER BY ALL;
