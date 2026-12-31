WITH side AS (
  SELECT comparison_id, 'old' AS side, old_feed_id AS feed_id FROM comparison
  UNION ALL
  SELECT comparison_id, 'new', new_feed_id FROM comparison
),
scope_date AS (
  SELECT s.comparison_id, s.scope_id, s.calendar_id, side.side, side.feed_id, unnest(generate_series(f.valid_from, f.valid_to, INTERVAL 1 DAY))::DATE AS date
  FROM match_scope s
  JOIN side USING (comparison_id)
  JOIN feed f USING (feed_id)
  UNION
  SELECT DISTINCT s.comparison_id, s.scope_id, s.calendar_id, side.side, side.feed_id, d.date
  FROM match_scope s
  JOIN side USING (comparison_id)
  JOIN scope_line l ON l.comparison_id = s.comparison_id AND l.scope_id = s.scope_id AND l.side = side.side
  JOIN pattern p ON p.feed_id = side.feed_id AND p.line_uid = l.line_uid
  JOIN trip t ON t.feed_id = p.feed_id AND t.pattern_uid = p.pattern_uid
  JOIN service_day d ON d.feed_id = t.feed_id AND d.service_uid = t.service_uid
),
listed AS (
  SELECT comparison_id, scope_id, 'old' AS side, old_date AS date, day_group_id, unpaired_reason FROM date_pair WHERE old_date IS NOT NULL
  UNION ALL
  SELECT comparison_id, scope_id, 'new', new_date, day_group_id, unpaired_reason FROM date_pair WHERE new_date IS NOT NULL
),
judged AS (
  SELECT s.*, l.date IS NOT NULL AS is_listed, l.unpaired_reason, g.day_type AS group_type, m.day_type
  FROM scope_date s
  LEFT JOIN listed l USING (comparison_id, scope_id, side, date)
  LEFT JOIN day_group g ON g.comparison_id = s.comparison_id AND g.day_group_id = l.day_group_id
  LEFT JOIN day_type_member m ON m.feed_id = s.feed_id AND m.calendar_id = s.calendar_id AND m.date = s.date
),
free AS (
  SELECT comparison_id, scope_id, side, date
  FROM judged
  WHERE unpaired_reason = 'no_counterpart_date'
),
allowed AS (
  SELECT c.comparison_id, n.valid_from - o.valid_from AS year_shift, 7 * r.max_date_offset_weeks AS max_offset
  FROM comparison c
  JOIN feed o ON o.feed_id = c.old_feed_id
  JOIN feed n ON n.feed_id = c.new_feed_id
  LEFT JOIN matching_rule r USING (comparison_id)
)
SELECT comparison_id, scope_id, side, date, 'not_listed' AS problem
FROM judged
WHERE NOT is_listed
UNION ALL
SELECT comparison_id, scope_id, side, date, 'day_type_unknown'
FROM judged
WHERE day_type IS NULL
UNION ALL
SELECT comparison_id, scope_id, side, date, 'day_type_contradicts_pair'
FROM judged
WHERE is_listed AND CASE
  WHEN group_type IS NOT NULL THEN group_type <> day_type
  ELSE (unpaired_reason = 'day_type_excluded') <> (day_type = 'excluded')
END
UNION ALL
SELECT l.comparison_id, l.scope_id, l.side, l.date, 'date_of_no_feed'
FROM listed l
ANTI JOIN scope_date s USING (comparison_id, scope_id, side, date)
UNION ALL
SELECT p.comparison_id, p.scope_id, 'old', p.old_date, 'dates_too_far_apart'
FROM date_pair p
JOIN allowed a USING (comparison_id)
WHERE p.day_group_id IS NOT NULL
  AND NOT coalesce(abs(p.new_date - p.old_date - a.year_shift) <= a.max_offset, false)
UNION ALL
SELECT DISTINCT o.comparison_id, o.scope_id, 'old', o.date, 'counterpart_was_left_over'
FROM free o
JOIN free n USING (comparison_id, scope_id)
JOIN allowed a USING (comparison_id)
WHERE o.side = 'old' AND n.side = 'new'
  AND isodow(o.date) = isodow(n.date)
  AND abs(n.date - o.date - a.year_shift) <= a.max_offset
ORDER BY ALL;
