WITH gone AS (
  SELECT m.comparison_id, m.match_id, m.day_group_id, k.seq, s.new_uid AS station
  FROM trip_match m
  JOIN comparison c USING (comparison_id)
  JOIN call k ON k.feed_id = c.old_feed_id AND k.trip_uid = m.old_uid AND k.seq BETWEEN m.old_from_seq AND m.old_to_seq
  JOIN stop p ON p.feed_id = k.feed_id AND p.stop_uid = k.stop_uid
  JOIN stop_match s ON s.comparison_id = m.comparison_id AND s.old_uid = coalesce(p.parent_uid, p.stop_uid)
  WHERE m.relation = 'only_old' AND m.method = 'unmatched' AND s.new_uid IS NOT NULL
),
fresh AS (
  SELECT m.comparison_id, m.match_id, m.day_group_id, k.seq, coalesce(p.parent_uid, p.stop_uid) AS station
  FROM trip_match m
  JOIN comparison c USING (comparison_id)
  JOIN call k ON k.feed_id = c.new_feed_id AND k.trip_uid = m.new_uid AND k.seq BETWEEN m.new_from_seq AND m.new_to_seq
  JOIN stop p ON p.feed_id = k.feed_id AND p.stop_uid = k.stop_uid
  WHERE m.relation = 'only_new' AND m.method = 'unmatched'
),
shared AS (
  SELECT
    o.comparison_id, o.day_group_id, o.match_id AS old_match, n.match_id AS new_match,
    n.seq > min(n.seq) OVER (
      PARTITION BY o.comparison_id, o.match_id, n.match_id
      ORDER BY o.seq RANGE BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
    ) AS second_station_in_order
  FROM gone o
  JOIN fresh n USING (comparison_id, day_group_id, station)
)
SELECT DISTINCT comparison_id, old_match, new_match, 'both_unmatched_on_the_same_way' AS problem
FROM shared
WHERE second_station_in_order
ORDER BY ALL;
