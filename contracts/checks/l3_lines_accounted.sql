WITH side AS (
  SELECT comparison_id, 'old' AS side, old_feed_id AS feed_id FROM comparison
  UNION ALL
  SELECT comparison_id, 'new', new_feed_id FROM comparison
),
served AS (
  SELECT DISTINCT side.comparison_id, side.side, side.feed_id, pattern.line_uid
  FROM side
  JOIN trip USING (feed_id)
  JOIN pattern USING (feed_id, pattern_uid)
),
listed AS (
  SELECT comparison_id, 'old' AS side, old_uid AS line_uid, new_uid AS other_uid FROM line_match WHERE old_uid IS NOT NULL
  UNION ALL
  SELECT comparison_id, 'new', new_uid, old_uid FROM line_match WHERE new_uid IS NOT NULL
)
SELECT comparison_id, side, line_uid, 'not_listed' AS problem
FROM served
ANTI JOIN listed USING (comparison_id, side, line_uid)
UNION ALL
SELECT comparison_id, side, line_uid, 'in_no_scope'
FROM served
ANTI JOIN scope_line USING (comparison_id, side, line_uid)
UNION ALL
SELECT comparison_id, side, line_uid, 'matched_and_unmatched'
FROM listed
GROUP BY ALL
HAVING count(*) > 1 AND count(*) > count(other_uid)
UNION ALL
SELECT m.comparison_id, 'old', m.old_uid, 'matched_lines_in_two_scopes'
FROM line_match m
JOIN scope_line o ON o.comparison_id = m.comparison_id AND o.side = 'old' AND o.line_uid = m.old_uid
JOIN scope_line n ON n.comparison_id = m.comparison_id AND n.side = 'new' AND n.line_uid = m.new_uid
WHERE o.scope_id <> n.scope_id
UNION ALL
SELECT DISTINCT a.comparison_id, a.side, a.line_uid, 'linked_lines_in_two_scopes'
FROM served s
JOIN trip_link l USING (feed_id)
JOIN trip ft ON ft.feed_id = l.feed_id AND ft.trip_uid = l.from_trip_uid
JOIN trip tt ON tt.feed_id = l.feed_id AND tt.trip_uid = l.to_trip_uid
JOIN pattern fp ON fp.feed_id = ft.feed_id AND fp.pattern_uid = ft.pattern_uid AND fp.line_uid = s.line_uid
JOIN pattern tp ON tp.feed_id = tt.feed_id AND tp.pattern_uid = tt.pattern_uid
JOIN scope_line a ON a.comparison_id = s.comparison_id AND a.side = s.side AND a.line_uid = fp.line_uid
JOIN scope_line b ON b.comparison_id = s.comparison_id AND b.side = s.side AND b.line_uid = tp.line_uid
WHERE a.scope_id <> b.scope_id
UNION ALL
SELECT m.comparison_id, CASE WHEN m.old_uid IS NULL THEN 'new' ELSE 'old' END, coalesce(m.old_uid, m.new_uid), 'certain_without_the_measured_margin'
FROM line_match m
LEFT JOIN matching_rule r USING (comparison_id)
WHERE m.certain
  AND NOT coalesce(
    CASE
      WHEN m.relation IN ('only_old', 'only_new') THEN m.runner_up_overlap < r.candidate_line_overlap
      ELSE m.station_overlap >= r.min_line_overlap AND m.station_overlap - m.runner_up_overlap >= r.min_line_margin
    END,
    false
  )
ORDER BY ALL;
