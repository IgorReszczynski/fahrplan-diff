WITH RECURSIVE side AS (
  SELECT comparison_id, 'old' AS side, old_feed_id AS feed_id FROM comparison
  UNION ALL
  SELECT comparison_id, 'new', new_feed_id FROM comparison
),
calendar AS (
  SELECT calendar_id, min(canton) AS canton FROM calendar_canton GROUP BY calendar_id HAVING count(*) = 1
),
linked AS (
  SELECT k.feed_id, k.from_trip_uid, k.to_trip_uid, d.date
  FROM trip_link k
  JOIN service_day d USING (feed_id, service_uid)
),
counted_trip AS (
  SELECT s.comparison_id, s.side, s.feed_id, t.trip_uid, t.service_uid
  FROM side s
  JOIN trip t USING (feed_id)
  JOIN pattern n USING (feed_id, pattern_uid)
  ANTI JOIN interval_line i ON i.comparison_id = s.comparison_id AND i.line_side = s.side AND i.line_uid = n.line_uid
),
entry AS (
  SELECT
    t.comparison_id, m.ref_date, t.side, t.feed_id, t.trip_uid, t.service_uid, place.bfs_nr, p.place_id,
    CAST(floor((k.dep_s - m.day_cut_s) / 86400) AS INTEGER) AS days_later,
    min(k.seq) AS seq
  FROM counted_trip t
  JOIN municipal_status m USING (comparison_id)
  JOIN call k ON k.feed_id = t.feed_id AND k.trip_uid = t.trip_uid AND k.can_board
  JOIN stop_place p
    ON p.comparison_id = m.comparison_id AND p.ref_date = m.ref_date AND p.feed_id = k.feed_id AND p.stop_uid = k.stop_uid
  JOIN place ON place.ref_date = p.ref_date AND place.place_id = p.place_id AND place.kind = 'municipality'
  GROUP BY ALL
),
leaving AS (
  SELECT t.comparison_id, p.ref_date, t.side, t.feed_id, t.trip_uid, p.place_id, min(k.seq) AS first_seq, max(k.seq) AS seq
  FROM counted_trip t
  JOIN call k ON k.feed_id = t.feed_id AND k.trip_uid = t.trip_uid AND k.can_alight
  JOIN stop_place p ON p.comparison_id = t.comparison_id AND p.feed_id = k.feed_id AND p.stop_uid = k.stop_uid
  GROUP BY ALL
),
onward AS (
  SELECT e.comparison_id, e.ref_date, e.side, e.feed_id, e.place_id, e.trip_uid AS first_uid, e.days_later, l.to_trip_uid AS trip_uid, l.date
  FROM entry e
  JOIN linked l ON l.feed_id = e.feed_id AND l.from_trip_uid = e.trip_uid
  UNION
  SELECT o.comparison_id, o.ref_date, o.side, o.feed_id, o.place_id, o.first_uid, o.days_later, l.to_trip_uid, o.date
  FROM onward o
  JOIN linked l ON l.feed_id = o.feed_id AND l.from_trip_uid = o.trip_uid AND l.date = o.date
  ANTI JOIN entry again
    ON again.comparison_id = o.comparison_id AND again.ref_date = o.ref_date AND again.side = o.side AND again.place_id = o.place_id
    AND again.trip_uid = o.trip_uid AND again.days_later = o.days_later
),
reached AS (
  SELECT e.comparison_id, e.ref_date, e.bfs_nr, e.side, l.place_id, e.trip_uid, e.days_later, d.date + e.days_later AS date, false AS linked
  FROM entry e
  JOIN leaving l
    ON l.comparison_id = e.comparison_id AND l.ref_date = e.ref_date AND l.side = e.side AND l.trip_uid = e.trip_uid
    AND l.seq > e.seq AND l.place_id <> e.place_id
  JOIN service_day d ON d.feed_id = e.feed_id AND d.service_uid = e.service_uid
  UNION ALL
  SELECT e.comparison_id, e.ref_date, e.bfs_nr, e.side, l.place_id, e.trip_uid, e.days_later, o.date + e.days_later, true
  FROM entry e
  JOIN onward o
    ON o.comparison_id = e.comparison_id AND o.ref_date = e.ref_date AND o.side = e.side AND o.place_id = e.place_id
    AND o.first_uid = e.trip_uid AND o.days_later = e.days_later
  LEFT JOIN entry again
    ON again.comparison_id = o.comparison_id AND again.ref_date = o.ref_date AND again.side = o.side AND again.place_id = o.place_id
    AND again.trip_uid = o.trip_uid AND again.days_later = o.days_later
  JOIN leaving l
    ON l.comparison_id = e.comparison_id AND l.ref_date = e.ref_date AND l.side = e.side AND l.trip_uid = o.trip_uid
    AND l.place_id <> e.place_id AND (again.seq IS NULL OR l.first_seq < again.seq)
),
ride AS (
  SELECT comparison_id, ref_date, bfs_nr, side, place_id, trip_uid, days_later, date, bool_and(linked) AS linked FROM reached GROUP BY ALL
),
served AS (
  SELECT comparison_id, ref_date, bfs_nr, side, place_id, date, count(*) AS trips, count(*) FILTER (linked) AS linked_trips FROM ride GROUP BY ALL
),
day AS (
  SELECT r.comparison_id, r.ref_date, r.bfs_nr, s.side, y.day_type, y.date
  FROM (SELECT DISTINCT comparison_id, ref_date, bfs_nr FROM municipality_line) r
  JOIN municipality m USING (bfs_nr, ref_date)
  JOIN side s USING (comparison_id)
  JOIN calendar c USING (canton)
  JOIN day_type_member y ON y.feed_id = s.feed_id AND y.calendar_id = c.calendar_id AND y.day_type <> 'excluded'
),
dates AS (
  SELECT comparison_id, ref_date, bfs_nr, side, day_type, count(*) AS total FROM day GROUP BY ALL
),
per_type AS (
  SELECT comparison_id, ref_date, bfs_nr, side, day_type, place_id, count(*) AS dates, sum(trips) AS trips, sum(linked_trips) AS linked_trips
  FROM day
  JOIN served USING (comparison_id, ref_date, bfs_nr, side, date)
  GROUP BY ALL
),
stated AS (
  SELECT
    comparison_id, ref_date, bfs_nr, day_type, place_id,
    unnest(['old', 'new']) AS side,
    unnest([old_dates_served, new_dates_served]) AS dates,
    unnest([old_dates_total, new_dates_total]) AS total,
    unnest([old_trips, new_trips]) AS trips,
    unnest([old_linked_trips, new_linked_trips]) AS linked_trips
  FROM direct_destination
)
SELECT
  s.comparison_id, s.ref_date, s.bfs_nr, s.day_type, s.place_id, s.side, s.dates, s.total, s.trips, s.linked_trips,
  coalesce(p.dates, 0) AS dates_by_l2, d.total AS total_by_l2, coalesce(p.trips, 0) AS trips_by_l2, coalesce(p.linked_trips, 0) AS linked_by_l2,
  'dates_or_trips_differ_from_l2' AS problem
FROM stated s
LEFT JOIN dates d USING (comparison_id, ref_date, bfs_nr, side, day_type)
LEFT JOIN per_type p USING (comparison_id, ref_date, bfs_nr, side, day_type, place_id)
WHERE s.dates IS NOT NULL
  AND (
    s.dates <> coalesce(p.dates, 0) OR s.total IS DISTINCT FROM d.total OR s.trips <> coalesce(p.trips, 0)
    OR s.linked_trips <> coalesce(p.linked_trips, 0)
  )
UNION ALL
SELECT
  p.comparison_id, p.ref_date, p.bfs_nr, p.day_type, p.place_id, p.side, NULL, NULL, NULL, NULL, p.dates, d.total, p.trips, p.linked_trips, 'destination_not_listed'
FROM per_type p
JOIN dates d USING (comparison_id, ref_date, bfs_nr, side, day_type)
ANTI JOIN stated s USING (comparison_id, ref_date, bfs_nr, side, day_type, place_id)
ORDER BY ALL;
