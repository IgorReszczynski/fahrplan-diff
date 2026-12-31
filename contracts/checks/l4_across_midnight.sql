WITH part AS (
  SELECT
    m.comparison_id, m.match_id, g.scope_id, m.relation = 'only_old' OR m.method = 'replaced' AS is_open,
    'old' AS side, c.old_feed_id AS feed_id, m.old_uid AS trip_uid, m.old_from_seq AS from_seq
  FROM trip_match m
  JOIN comparison c USING (comparison_id)
  JOIN day_group g USING (comparison_id, day_group_id)
  WHERE m.old_uid IS NOT NULL
  UNION ALL
  SELECT
    m.comparison_id, m.match_id, g.scope_id, m.relation = 'only_new' OR m.method = 'replaced',
    'new', c.new_feed_id, m.new_uid, m.new_from_seq
  FROM trip_match m
  JOIN comparison c USING (comparison_id)
  JOIN day_group g USING (comparison_id, day_group_id)
  WHERE m.new_uid IS NOT NULL
),
start AS (
  SELECT
    p.comparison_id, p.match_id, p.scope_id, p.side, k.dep_s,
    CASE p.side WHEN 'old' THEN s.new_uid ELSE coalesce(q.parent_uid, q.stop_uid) END AS station
  FROM part p
  JOIN call k ON k.feed_id = p.feed_id AND k.trip_uid = p.trip_uid AND k.seq = p.from_seq
  JOIN stop q ON q.feed_id = k.feed_id AND q.stop_uid = k.stop_uid
  LEFT JOIN stop_match s ON p.side = 'old' AND s.comparison_id = p.comparison_id AND s.old_uid = coalesce(q.parent_uid, q.stop_uid)
  WHERE p.is_open
)
SELECT DISTINCT e.comparison_id, e.event_id, 'same_clock_time_on_the_next_date' AS problem
FROM start o
JOIN start n
  ON n.comparison_id = o.comparison_id AND n.scope_id = o.scope_id AND n.side = 'new' AND n.station = o.station
JOIN matching_rule r ON r.comparison_id = o.comparison_id
JOIN event_match x ON x.comparison_id = o.comparison_id AND x.match_id IN (o.match_id, n.match_id)
JOIN change_event e ON e.comparison_id = x.comparison_id AND e.event_id = x.event_id
WHERE o.side = 'old' AND abs(abs(o.dep_s - n.dep_s) - 86400) <= r.shift_limit_s
  AND e.type IN ('trip_removed', 'trip_added', 'trip_replaced')
ORDER BY ALL;
