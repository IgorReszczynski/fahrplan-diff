WITH side AS (
  SELECT comparison_id, 'old' AS side, old_feed_id AS feed_id FROM comparison
  UNION ALL
  SELECT comparison_id, 'new', new_feed_id FROM comparison
),
part AS (
  SELECT comparison_id, 'old' AS side, match_id, day_group_id, old_uid AS trip_uid, old_from_seq AS from_seq, old_to_seq AS to_seq
  FROM trip_match WHERE relation = 'only_old'
  UNION ALL
  SELECT comparison_id, 'new', match_id, day_group_id, new_uid, new_from_seq, new_to_seq
  FROM trip_match WHERE relation = 'only_new'
),
free AS (
  SELECT
    p.comparison_id, p.side, p.trip_uid, g.scope_id, g.day_type, a.dep_s, b.arr_s,
    coalesce(sa.parent_uid, sa.stop_uid) AS first_station, coalesce(sb.parent_uid, sb.stop_uid) AS last_station
  FROM part p
  JOIN side USING (comparison_id, side)
  JOIN day_group g USING (comparison_id, day_group_id)
  JOIN call a ON a.feed_id = side.feed_id AND a.trip_uid = p.trip_uid AND a.seq = p.from_seq
  JOIN call b ON b.feed_id = side.feed_id AND b.trip_uid = p.trip_uid AND b.seq = p.to_seq
  JOIN stop sa ON sa.feed_id = a.feed_id AND sa.stop_uid = a.stop_uid
  JOIN stop sb ON sb.feed_id = b.feed_id AND sb.stop_uid = b.stop_uid
)
SELECT DISTINCT o.comparison_id, o.trip_uid AS old_trip, n.trip_uid AS new_trip, o.scope_id AS old_scope, n.scope_id AS new_scope
FROM free o
JOIN stop_match ma ON ma.comparison_id = o.comparison_id AND ma.old_uid = o.first_station
JOIN stop_match mb ON mb.comparison_id = o.comparison_id AND mb.old_uid = o.last_station
JOIN free n
  ON n.comparison_id = o.comparison_id AND n.side = 'new'
  AND n.first_station = ma.new_uid AND n.last_station = mb.new_uid
  AND n.dep_s = o.dep_s AND n.arr_s = o.arr_s AND n.day_type = o.day_type
WHERE o.side = 'old' AND n.scope_id <> o.scope_id
ORDER BY ALL;
