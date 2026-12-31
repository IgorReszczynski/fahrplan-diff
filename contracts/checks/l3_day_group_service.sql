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
  SELECT DISTINCT side.comparison_id, side.side, l.scope_id, d.date, t.trip_uid
  FROM side
  JOIN scope_line l ON l.comparison_id = side.comparison_id AND l.side = side.side
  JOIN pattern p ON p.feed_id = side.feed_id AND p.line_uid = l.line_uid
  JOIN trip t ON t.feed_id = p.feed_id AND t.pattern_uid = p.pattern_uid
  JOIN service_day d ON d.feed_id = t.feed_id AND d.service_uid = t.service_uid
),
service AS (
  SELECT listed.*, coalesce(list(a.trip_uid ORDER BY a.trip_uid) FILTER (a.trip_uid IS NOT NULL), []) AS trips
  FROM listed
  LEFT JOIN active a USING (comparison_id, scope_id, side, date)
  GROUP BY ALL
)
SELECT comparison_id, scope_id, day_group_id, side, count(DISTINCT trips) AS different_days
FROM service
GROUP BY ALL
HAVING count(DISTINCT trips) > 1
ORDER BY ALL;
