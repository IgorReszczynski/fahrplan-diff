WITH side AS (
  SELECT comparison_id, 'old' AS side, old_feed_id AS feed_id FROM comparison
  UNION ALL
  SELECT comparison_id, 'new', new_feed_id FROM comparison
),
calendar AS (
  SELECT calendar_id, min(canton) AS canton FROM calendar_canton GROUP BY calendar_id HAVING count(*) = 1
),
departure AS (
  SELECT k.feed_id, k.trip_uid, k.stop_uid, k.dep_s
  FROM call k
  JOIN (
    SELECT feed_id, trip_uid, max(seq) AS last_seq, max(seq) FILTER (can_alight) AS last_exit
    FROM call
    GROUP BY feed_id, trip_uid
  ) x USING (feed_id, trip_uid)
  WHERE k.can_board AND (
    k.seq < x.last_exit
    OR (k.seq = x.last_seq AND EXISTS (FROM trip_link l WHERE l.feed_id = k.feed_id AND l.from_trip_uid = k.trip_uid))
  )
),
per_service AS (
  SELECT
    s.comparison_id, m.ref_date, place.bfs_nr, s.side, s.feed_id, t.service_uid,
    CAST(floor((d.dep_s - m.day_cut_s) / 86400) AS INTEGER) AS days_later,
    count(*) AS departures, min(d.dep_s) AS first_s, max(d.dep_s) AS last_s
  FROM municipal_status m
  JOIN side s USING (comparison_id)
  JOIN stop_place p ON p.comparison_id = m.comparison_id AND p.ref_date = m.ref_date AND p.feed_id = s.feed_id
  JOIN place ON place.ref_date = p.ref_date AND place.place_id = p.place_id AND place.kind = 'municipality'
  JOIN departure d ON d.feed_id = p.feed_id AND d.stop_uid = p.stop_uid
  JOIN trip t ON t.feed_id = d.feed_id AND t.trip_uid = d.trip_uid
  JOIN pattern n ON n.feed_id = t.feed_id AND n.pattern_uid = t.pattern_uid
  ANTI JOIN interval_line i ON i.comparison_id = s.comparison_id AND i.line_side = s.side AND i.line_uid = n.line_uid
  GROUP BY ALL
),
per_date AS (
  SELECT
    v.comparison_id, v.ref_date, v.bfs_nr, v.side, y.date + v.days_later AS date,
    sum(v.departures) AS departures,
    min(v.first_s - 86400 * v.days_later) AS first_s,
    max(v.last_s - 86400 * v.days_later) AS last_s
  FROM per_service v
  JOIN service_day y USING (feed_id, service_uid)
  GROUP BY ALL
),
day AS (
  SELECT r.comparison_id, r.ref_date, r.bfs_nr, s.side, y.day_type, n.departures, n.first_s, n.last_s
  FROM (SELECT DISTINCT comparison_id, ref_date, bfs_nr FROM municipality_metric) r
  JOIN municipality m USING (bfs_nr, ref_date)
  JOIN side s USING (comparison_id)
  JOIN calendar c USING (canton)
  JOIN day_type_member y ON y.feed_id = s.feed_id AND y.calendar_id = c.calendar_id AND y.day_type <> 'excluded'
  LEFT JOIN per_date n
    ON n.comparison_id = r.comparison_id AND n.ref_date = r.ref_date AND n.bfs_nr = r.bfs_nr
    AND n.side = s.side AND n.date = y.date
),
clock AS (
  SELECT comparison_id, ref_date, bfs_nr, side, day_type, 'first_departure' AS metric, first_s AS value FROM day
  UNION ALL
  SELECT comparison_id, ref_date, bfs_nr, side, day_type, 'last_departure', last_s FROM day
),
counted AS (
  SELECT comparison_id, ref_date, bfs_nr, side, day_type, metric, value, count(*) AS holding FROM clock GROUP BY ALL
),
expected AS (
  SELECT
    comparison_id, ref_date, bfs_nr, side, day_type, metric, value, holding,
    sum(holding) OVER (PARTITION BY comparison_id, ref_date, bfs_nr, side, day_type, metric) AS total
  FROM counted
  QUALIFY holding = max(holding) OVER (PARTITION BY comparison_id, ref_date, bfs_nr, side, day_type, metric)
  UNION ALL
  SELECT comparison_id, ref_date, bfs_nr, side, day_type, 'stop_departures', sum(departures), NULL, count(*)
  FROM day
  GROUP BY comparison_id, ref_date, bfs_nr, side, day_type
),
stated AS (
  SELECT
    comparison_id, ref_date, bfs_nr, 'old' AS side, day_type, metric,
    old_value AS value, old_dates_holding AS holding, old_dates_total AS total
  FROM municipality_metric WHERE old_state <> 'unknown'
  UNION ALL
  SELECT comparison_id, ref_date, bfs_nr, 'new', day_type, metric, new_value, new_dates_holding, new_dates_total
  FROM municipality_metric WHERE new_state <> 'unknown'
)
SELECT s.*, e.value AS value_by_l2, e.holding AS holding_by_l2, e.total AS total_by_l2
FROM stated s
LEFT JOIN expected e USING (comparison_id, ref_date, bfs_nr, side, day_type, metric)
WHERE NOT EXISTS (
  FROM expected x
  WHERE x.comparison_id = s.comparison_id AND x.ref_date = s.ref_date AND x.bfs_nr = s.bfs_nr
    AND x.side = s.side AND x.day_type = s.day_type AND x.metric = s.metric
    AND x.value IS NOT DISTINCT FROM s.value
    AND x.holding IS NOT DISTINCT FROM s.holding
    AND x.total IS NOT DISTINCT FROM s.total
)
ORDER BY ALL;
