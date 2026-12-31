WITH day_type AS (
  SELECT unnest(['weekday', 'saturday', 'sunday']) AS day_type
),
counted AS (
  SELECT DISTINCT l.comparison_id, l.ref_date, l.bfs_nr
  FROM municipality_line l
  ANTI JOIN interval_line i USING (comparison_id, line_side, line_uid)
),
lift AS (
  SELECT DISTINCT l.comparison_id, l.ref_date, l.bfs_nr, l.line_side, l.line_uid
  FROM municipality_line l
  SEMI JOIN interval_line i USING (comparison_id, line_side, line_uid)
  LEFT JOIN line_match m
    ON l.line_side = 'new' AND m.comparison_id = l.comparison_id AND m.new_uid = l.line_uid AND m.old_uid IS NOT NULL
  WHERE m.old_uid IS NULL
)
SELECT c.comparison_id, c.ref_date, c.bfs_nr, NULL AS line_uid, d.day_type, metric.metric
FROM counted c
CROSS JOIN day_type d
CROSS JOIN (SELECT unnest(['stop_departures', 'first_departure', 'last_departure']) AS metric) metric
ANTI JOIN municipality_metric m
  ON m.comparison_id = c.comparison_id AND m.ref_date = c.ref_date AND m.bfs_nr = c.bfs_nr
  AND m.day_type = d.day_type AND m.metric = metric.metric
UNION ALL
SELECT l.comparison_id, l.ref_date, l.bfs_nr, l.line_uid, d.day_type, metric.metric
FROM lift l
CROSS JOIN day_type d
CROSS JOIN (SELECT unnest(['operating_start', 'operating_end', 'interval']) AS metric) metric
ANTI JOIN interval_service i
  ON i.comparison_id = l.comparison_id AND i.ref_date = l.ref_date AND i.bfs_nr = l.bfs_nr
  AND i.line_side = l.line_side AND i.line_uid = l.line_uid AND i.day_type = d.day_type AND i.metric = metric.metric
ORDER BY ALL;
