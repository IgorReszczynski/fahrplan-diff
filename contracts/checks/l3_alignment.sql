WITH side AS (
  SELECT comparison_id, 'old' AS side, old_feed_id AS feed_id FROM comparison
  UNION ALL
  SELECT comparison_id, 'new', new_feed_id FROM comparison
),
part AS (
  SELECT comparison_id, 'old' AS side, match_id, relation, old_uid AS trip_uid, old_from_seq AS from_seq, old_to_seq AS to_seq
  FROM trip_match WHERE relation IN ('same', 'changed')
  UNION ALL
  SELECT comparison_id, 'new', match_id, relation, new_uid, new_from_seq, new_to_seq
  FROM trip_match WHERE relation IN ('same', 'changed')
),
kept AS (
  SELECT
    p.comparison_id, p.side, p.match_id, p.relation, c.arr_s, c.dep_s, c.seq, p.from_seq, p.to_seq,
    coalesce(s.parent_uid, s.stop_uid) AS station,
    row_number() OVER (PARTITION BY p.comparison_id, p.side, p.match_id ORDER BY c.seq) AS n
  FROM part p
  JOIN side USING (comparison_id, side)
  JOIN call c ON c.feed_id = side.feed_id AND c.trip_uid = p.trip_uid AND c.seq BETWEEN p.from_seq AND p.to_seq
  JOIN stop s ON s.feed_id = c.feed_id AND s.stop_uid = c.stop_uid
  ANTI JOIN skipped_call k
    ON k.comparison_id = p.comparison_id AND k.match_id = p.match_id AND k.side = p.side AND k.seq = c.seq
),
facing AS (
  SELECT
    coalesce(o.comparison_id, n.comparison_id) AS comparison_id,
    coalesce(o.match_id, n.match_id) AS match_id,
    coalesce(o.relation, n.relation) AS relation,
    coalesce(o.n, n.n) AS n,
    m.old_uid IS NOT NULL AS same_station,
    (o.n = 1 OR n.n = 1 OR o.arr_s IS NOT DISTINCT FROM n.arr_s)
      AND (o.seq = o.to_seq OR n.seq = n.to_seq OR o.dep_s IS NOT DISTINCT FROM n.dep_s) AS same_time
  FROM (FROM kept WHERE side = 'old') o
  FULL JOIN (FROM kept WHERE side = 'new') n USING (comparison_id, match_id, n)
  LEFT JOIN stop_match m ON m.comparison_id = o.comparison_id AND m.old_uid = o.station AND m.new_uid = n.station
),
skipped AS (
  SELECT comparison_id, match_id, count(*) AS calls FROM skipped_call GROUP BY ALL
)
SELECT comparison_id, match_id, 'facing_calls_at_different_stations' AS problem
FROM facing
GROUP BY ALL
HAVING NOT bool_and(same_station)
UNION ALL
SELECT f.comparison_id, f.match_id, 'relation_contradicts_times'
FROM facing f
LEFT JOIN skipped s USING (comparison_id, match_id)
GROUP BY f.comparison_id, f.match_id, f.relation, s.calls
HAVING (f.relation = 'same') <> (coalesce(bool_and(f.same_time), false) AND s.calls IS NULL)
UNION ALL
SELECT p.comparison_id, p.match_id, 'part_does_not_start_and_end_at_a_kept_call'
FROM part p
LEFT JOIN kept k USING (comparison_id, side, match_id)
GROUP BY p.comparison_id, p.match_id, p.side, p.from_seq, p.to_seq
HAVING min(k.seq) IS DISTINCT FROM p.from_seq OR max(k.seq) IS DISTINCT FROM p.to_seq
UNION ALL
SELECT k.comparison_id, k.match_id, 'skipped_call_outside_its_part'
FROM skipped_call k
LEFT JOIN part p USING (comparison_id, match_id, side)
WHERE NOT coalesce(k.seq > p.from_seq AND k.seq < p.to_seq, false)
ORDER BY ALL;
