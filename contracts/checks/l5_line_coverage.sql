WITH shown AS (
  SELECT
    'municipality_metric' AS source, comparison_id, ref_date, bfs_nr, scope, day_type, metric AS item,
    NULL AS line_side, NULL AS line_uid, comparable, reason, confirmation
  FROM municipality_metric
  UNION ALL
  SELECT
    'place_metric', comparison_id, ref_date, bfs_nr, scope, day_type, concat_ws(' ', place_id, direction, metric),
    NULL, NULL, comparable, reason, confirmation
  FROM place_metric
  UNION ALL
  SELECT
    'place_wait', comparison_id, ref_date, bfs_nr, scope, day_type, concat_ws(' ', place_id, direction, band),
    NULL, NULL, comparable, reason, confirmation
  FROM place_wait
  UNION ALL
  SELECT
    'direct_destination', comparison_id, ref_date, bfs_nr, scope, day_type, place_id,
    NULL, NULL, status <> 'not_comparable', reason, confirmation
  FROM direct_destination
  UNION ALL
  SELECT
    'interval_service', comparison_id, ref_date, bfs_nr, scope, day_type, concat_ws(' ', line_side, line_uid, metric),
    line_side, line_uid, comparable, reason, confirmation
  FROM interval_service
),
line_reason AS (
  SELECT
    comparison_id, ref_date, bfs_nr, scope, line_uid, status, in_totals,
    CASE WHEN status IN ('absent_voluntary', 'absent_unexplained') THEN 'outside_draft_coverage' ELSE status END AS reason
  FROM municipality_line_coverage
),
counted AS (
  SELECT
    s.source, s.comparison_id, s.ref_date, s.bfs_nr, s.scope, s.day_type, s.item, s.comparable, s.reason, s.confirmation,
    count(l.line_uid) AS lines,
    count(l.line_uid) FILTER (l.status <> 'complete') AS open_lines,
    coalesce(bool_or(l.reason = s.reason), false) AS reason_in_l4
  FROM shown s
  LEFT JOIN line_reason l
    ON l.comparison_id = s.comparison_id AND l.ref_date = s.ref_date AND l.bfs_nr = s.bfs_nr AND l.scope = s.scope
    AND CASE WHEN s.line_uid IS NULL THEN l.in_totals ELSE s.line_side = 'old' AND l.line_uid = s.line_uid END
  GROUP BY ALL
),
judged AS (
  SELECT
    counted.*,
    CASE
      WHEN new_feed.kind = 'final' THEN 'final'
      WHEN lines > 0 AND open_lines = 0 THEN 'confirmed'
      ELSE 'not_confirmed'
    END AS confirmation_by_l4
  FROM counted
  JOIN comparison c USING (comparison_id)
  JOIN feed new_feed ON new_feed.feed_id = c.new_feed_id
)
SELECT 'incomplete_line' AS problem, * FROM judged WHERE comparable AND open_lines > 0
UNION ALL
SELECT 'confirmation_differs_from_l4', * FROM judged WHERE confirmation <> confirmation_by_l4
UNION ALL
SELECT 'reason_differs_from_l4', * FROM judged
WHERE reason IN ('outside_draft_coverage', 'trips_may_be_missing', 'replacement_not_in_draft', 'unconfirmed')
  AND NOT reason_in_l4
  AND NOT (reason = 'unconfirmed' AND lines = 0 AND confirmation_by_l4 = 'not_confirmed')
ORDER BY ALL;
