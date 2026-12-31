WITH RECURSIVE side AS (
  SELECT comparison_id, 'old' AS line_side, old_feed_id AS feed_id FROM comparison
  UNION ALL
  SELECT comparison_id, 'new', new_feed_id FROM comparison
),
serving AS (
  SELECT p.comparison_id, p.ref_date, place.bfs_nr, side.line_side, call.feed_id, call.trip_uid
  FROM stop_place p
  JOIN side USING (comparison_id, feed_id)
  JOIN place ON place.ref_date = p.ref_date AND place.place_id = p.place_id AND place.kind = 'municipality'
  JOIN call ON call.feed_id = p.feed_id AND call.stop_uid = p.stop_uid
  UNION
  SELECT
    s.comparison_id, s.ref_date, s.bfs_nr, s.line_side, s.feed_id,
    CASE WHEN l.from_trip_uid = s.trip_uid THEN l.to_trip_uid ELSE l.from_trip_uid END
  FROM serving s
  JOIN trip_link l ON l.feed_id = s.feed_id AND s.trip_uid IN (l.from_trip_uid, l.to_trip_uid)
),
expected AS (
  SELECT DISTINCT s.comparison_id, s.ref_date, s.bfs_nr, s.line_side, pattern.line_uid
  FROM serving s
  JOIN trip ON trip.feed_id = s.feed_id AND trip.trip_uid = s.trip_uid
  JOIN pattern ON pattern.feed_id = trip.feed_id AND pattern.pattern_uid = trip.pattern_uid
),
listed AS (
  SELECT comparison_id, ref_date, bfs_nr, line_side, line_uid FROM municipality_line WHERE scope = 'inside'
)
SELECT 'line_not_listed' AS problem, * FROM (FROM expected EXCEPT FROM listed)
UNION ALL
SELECT 'line_does_not_serve', * FROM (FROM listed EXCEPT FROM expected)
ORDER BY ALL;
