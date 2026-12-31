WITH side AS (
  SELECT comparison_id, 'old' AS side, old_feed_id AS feed_id FROM comparison
  UNION ALL
  SELECT comparison_id, 'new', new_feed_id FROM comparison
),
station AS (
  SELECT feed_id, stop_uid, coalesce(parent_uid, stop_uid) AS uid FROM stop
),
served AS (
  SELECT DISTINCT side.comparison_id, side.side, side.feed_id, p.line_uid
  FROM side
  JOIN trip t USING (feed_id)
  JOIN pattern p USING (feed_id, pattern_uid)
),
hop AS (
  SELECT DISTINCT s.comparison_id, s.side, s.feed_id, s.line_uid, unnest(list_zip(p.stop_sequence[:-2], p.stop_sequence[2:])) AS stops
  FROM served s
  JOIN pattern p USING (feed_id, line_uid)
  WHERE EXISTS (FROM trip t WHERE t.feed_id = p.feed_id AND t.pattern_uid = p.pattern_uid)
),
segment AS (
  SELECT DISTINCT h.comparison_id, h.side, h.line_uid, least(a.uid, b.uid) AS a, greatest(a.uid, b.uid) AS b
  FROM hop h
  JOIN station a ON a.feed_id = h.feed_id AND a.stop_uid = h.stops[1]
  JOIN station b ON b.feed_id = h.feed_id AND b.stop_uid = h.stops[2]
  WHERE a.uid <> b.uid
),
segments AS (
  SELECT comparison_id, side, line_uid, count(*) AS n FROM segment GROUP BY ALL
),
shared_segments AS (
  SELECT
    o.comparison_id, o.line_uid AS old_uid, n.line_uid AS new_uid,
    (count(DISTINCT (o.a, o.b)) + count(DISTINCT (n.a, n.b))) / 2 AS n
  FROM segment o
  JOIN stop_match ma ON ma.comparison_id = o.comparison_id AND ma.old_uid = o.a
  JOIN stop_match mb ON mb.comparison_id = o.comparison_id AND mb.old_uid = o.b
  JOIN segment n
    ON n.comparison_id = o.comparison_id AND n.side = 'new'
    AND n.a = least(ma.new_uid, mb.new_uid) AND n.b = greatest(ma.new_uid, mb.new_uid)
  WHERE o.side = 'old'
  GROUP BY ALL
),
trip_end AS (
  SELECT feed_id, trip_uid, arg_min(stop_uid, seq) AS first_stop, arg_min(dep_s, seq) AS dep_s, arg_max(stop_uid, seq) AS last_stop, arg_max(arr_s, seq) AS arr_s
  FROM call
  GROUP BY ALL
),
ends AS (
  SELECT DISTINCT s.comparison_id, s.side, s.line_uid, a.uid AS a, e.dep_s, b.uid AS b, e.arr_s
  FROM served s
  JOIN pattern p USING (feed_id, line_uid)
  JOIN trip t USING (feed_id, pattern_uid)
  JOIN trip_end e USING (feed_id, trip_uid)
  JOIN station a ON a.feed_id = e.feed_id AND a.stop_uid = e.first_stop
  JOIN station b ON b.feed_id = e.feed_id AND b.stop_uid = e.last_stop
),
shared_ends AS (
  SELECT o.comparison_id, o.line_uid AS old_uid, n.line_uid AS new_uid, count(DISTINCT (o.a, o.dep_s, o.b, o.arr_s)) AS n
  FROM ends o
  JOIN stop_match ma ON ma.comparison_id = o.comparison_id AND ma.old_uid = o.a
  JOIN stop_match mb ON mb.comparison_id = o.comparison_id AND mb.old_uid = o.b
  JOIN ends n
    ON n.comparison_id = o.comparison_id AND n.side = 'new'
    AND n.a = ma.new_uid AND n.b = mb.new_uid AND n.dep_s = o.dep_s AND n.arr_s = o.arr_s
  WHERE o.side = 'old'
  GROUP BY ALL
),
attributes AS (
  SELECT s.comparison_id, s.side, s.line_uid, o.operator_id, o.sboid, k.route_key
  FROM served s
  JOIN line l USING (feed_id, line_uid)
  JOIN operator o USING (feed_id, operator_id)
  LEFT JOIN line_route_key k ON k.feed_id = s.feed_id AND k.line_uid = s.line_uid
),
pair AS (
  SELECT comparison_id, old_uid, new_uid FROM shared_segments
  UNION
  SELECT comparison_id, old_uid, new_uid FROM line_candidate
  UNION
  SELECT o.comparison_id, o.line_uid, n.line_uid
  FROM attributes o
  JOIN attributes n ON n.comparison_id = o.comparison_id AND n.side = 'new' AND n.route_key = o.route_key
  WHERE o.side = 'old'
),
measured AS (
  SELECT
    p.*,
    coalesce(s.n, 0) / (co.n + cn.n - coalesce(s.n, 0)) AS segment_overlap,
    coalesce(e.n, 0) AS shared_trips,
    o.route_key = n.route_key AS same_route_key,
    CASE WHEN o.sboid IS NOT NULL AND n.sboid IS NOT NULL THEN o.sboid = n.sboid ELSE o.operator_id = n.operator_id END AS same_operator
  FROM pair p
  LEFT JOIN shared_segments s USING (comparison_id, old_uid, new_uid)
  LEFT JOIN shared_ends e USING (comparison_id, old_uid, new_uid)
  LEFT JOIN segments co ON co.comparison_id = p.comparison_id AND co.side = 'old' AND co.line_uid = p.old_uid
  LEFT JOIN segments cn ON cn.comparison_id = p.comparison_id AND cn.side = 'new' AND cn.line_uid = p.new_uid
  LEFT JOIN attributes o ON o.comparison_id = p.comparison_id AND o.side = 'old' AND o.line_uid = p.old_uid
  LEFT JOIN attributes n ON n.comparison_id = p.comparison_id AND n.side = 'new' AND n.line_uid = p.new_uid
)
SELECT m.comparison_id, m.old_uid, m.new_uid, 'candidate_not_listed' AS problem
FROM measured m
LEFT JOIN matching_rule r USING (comparison_id)
ANTI JOIN line_candidate c USING (comparison_id, old_uid, new_uid)
WHERE coalesce(m.segment_overlap >= r.candidate_line_overlap, true) OR coalesce(m.same_route_key, false)
UNION ALL
SELECT c.comparison_id, c.old_uid, c.new_uid, 'measurement_differs'
FROM line_candidate c
JOIN measured m USING (comparison_id, old_uid, new_uid)
WHERE NOT coalesce(abs(c.segment_overlap - m.segment_overlap) < 1e-9, false)
  OR c.shared_trips IS DISTINCT FROM m.shared_trips
  OR c.same_route_key IS DISTINCT FROM m.same_route_key
  OR c.same_operator IS DISTINCT FROM m.same_operator
ORDER BY ALL;
