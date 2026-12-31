WITH served AS (
  SELECT DISTINCT p.feed_id, p.line_uid, m.canton
  FROM pattern p
  JOIN trip t USING (feed_id, pattern_uid)
  JOIN call k USING (feed_id, trip_uid)
  JOIN stop_place s USING (feed_id, stop_uid)
  JOIN place USING (ref_date, place_id)
  JOIN municipality m USING (bfs_nr, ref_date)
)
SELECT y.old_feed_id, y.old_line_uid, y.confirmed_by, y.confirmed_on, 'canton_without_a_stop_of_the_line' AS problem
FROM line_confirmation y
ANTI JOIN served s ON s.feed_id = y.old_feed_id AND s.line_uid = y.old_line_uid AND s.canton = y.confirmed_by
WHERE y.confirmed_by <> 'operator'
ORDER BY ALL;
