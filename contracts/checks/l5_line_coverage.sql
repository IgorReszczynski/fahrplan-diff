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
    l.comparison_id, l.ref_date, l.bfs_nr, l.scope, l.line_uid, l.status, l.in_totals,
    l.status <> 'complete' AND NOT (new_feed.kind = 'final' AND l.status = 'line_match_uncertain') AS blocks_totals,
    CASE WHEN l.status IN ('absent_voluntary', 'absent_unexplained') THEN 'outside_draft_coverage' ELSE l.status END AS reason
  FROM municipality_line_coverage l
  JOIN comparison c USING (comparison_id)
  JOIN feed new_feed ON new_feed.feed_id = c.new_feed_id
),
unclear_lift AS (
  SELECT DISTINCT l.comparison_id, l.ref_date, l.bfs_nr, l.scope
  FROM municipality_line l
  SEMI JOIN interval_line i USING (comparison_id, line_side, line_uid)
  JOIN line_match m
    ON m.comparison_id = l.comparison_id AND NOT m.certain
    AND CASE l.line_side WHEN 'old' THEN m.old_uid ELSE m.new_uid END = l.line_uid
),
counted AS (
  SELECT
    s.source, s.comparison_id, s.ref_date, s.bfs_nr, s.scope, s.day_type, s.item, s.comparable, s.reason, s.confirmation,
    s.line_uid IS NULL AS is_total,
    count(l.line_uid) AS lines,
    count(l.line_uid) FILTER (CASE WHEN s.line_uid IS NULL THEN l.blocks_totals ELSE l.status <> 'complete' END) AS open_lines,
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
SELECT 'lift_with_an_uncertain_match', * FROM judged
SEMI JOIN unclear_lift USING (comparison_id, ref_date, bfs_nr, scope)
WHERE comparable AND is_total
UNION ALL
SELECT 'confirmation_differs_from_l4', * FROM judged WHERE confirmation <> confirmation_by_l4
UNION ALL
SELECT 'reason_differs_from_l4', * FROM judged
WHERE reason IN ('outside_draft_coverage', 'trips_may_be_missing', 'replacement_not_in_draft', 'unconfirmed')
  AND NOT reason_in_l4
  AND NOT (reason = 'unconfirmed' AND lines = 0 AND confirmation_by_l4 = 'not_confirmed')
ORDER BY ALL;
