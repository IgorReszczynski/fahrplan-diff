WITH serving AS (
  SELECT DISTINCT c.comparison_id, coalesce(s.parent_uid, s.stop_uid) AS station, p.line_uid
  FROM comparison c
  JOIN call ON call.feed_id = c.old_feed_id
  JOIN stop s ON s.feed_id = call.feed_id AND s.stop_uid = call.stop_uid
  JOIN trip t ON t.feed_id = call.feed_id AND t.trip_uid = call.trip_uid
  JOIN pattern p ON p.feed_id = t.feed_id AND p.pattern_uid = t.pattern_uid
),
expected AS (
  SELECT s.comparison_id, s.station, CASE WHEN bool_and(coalesce(v.status = 'complete', false)) THEN 'complete' ELSE 'incomplete' END AS status
  FROM serving s
  LEFT JOIN coverage v ON v.comparison_id = s.comparison_id AND v.old_line_uid = s.line_uid
  GROUP BY s.comparison_id, s.station
)
SELECT e.comparison_id, e.station, e.status AS status_by_rule, v.status AS status_written
FROM expected e
LEFT JOIN stop_coverage v ON v.comparison_id = e.comparison_id AND v.old_stop_uid = e.station
WHERE v.status IS DISTINCT FROM e.status
ORDER BY ALL;
