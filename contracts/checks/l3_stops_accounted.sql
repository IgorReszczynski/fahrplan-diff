WITH side AS (
  SELECT comparison_id, 'old' AS side, old_feed_id AS feed_id FROM comparison
  UNION ALL
  SELECT comparison_id, 'new', new_feed_id FROM comparison
),
served AS (
  SELECT DISTINCT side.comparison_id, side.side, coalesce(stop.parent_uid, stop.stop_uid) AS uid
  FROM side
  JOIN call USING (feed_id)
  JOIN stop USING (feed_id, stop_uid)
),
listed AS (
  SELECT
    comparison_id, 'old' AS side, old_uid AS uid, relation, method, new_uid AS other_uid,
    count(*) OVER (PARTITION BY comparison_id, old_uid) AS own_rows,
    count(*) OVER (PARTITION BY comparison_id, new_uid) AS other_rows
  FROM stop_match
  UNION ALL
  SELECT
    comparison_id, 'new', new_uid, relation, method, old_uid,
    count(*) OVER (PARTITION BY comparison_id, new_uid),
    count(*) OVER (PARTITION BY comparison_id, old_uid)
  FROM stop_match
),
known AS (
  SELECT side.comparison_id, side.side, stop.*
  FROM side
  JOIN stop USING (feed_id)
)
SELECT comparison_id, side, uid, 'not_listed' AS problem
FROM served
ANTI JOIN listed USING (comparison_id, side, uid)
UNION ALL
SELECT l.comparison_id, l.side, l.uid, 'not_a_station'
FROM listed l
LEFT JOIN known k ON k.comparison_id = l.comparison_id AND k.side = l.side AND k.stop_uid = l.uid
WHERE l.uid IS NOT NULL AND k.level IS DISTINCT FROM 'station'
UNION ALL
SELECT comparison_id, side, uid, 'matched_and_unmatched'
FROM listed
WHERE uid IS NOT NULL AND other_uid IS NULL AND own_rows > 1
UNION ALL
SELECT comparison_id, side, uid, 'relation_contradicts_count'
FROM listed
WHERE side = 'old' AND uid IS NOT NULL AND other_uid IS NOT NULL
  AND CASE
    WHEN relation = 'split' THEN own_rows = 1 OR other_rows > 1
    WHEN relation = 'merged' THEN own_rows > 1 OR other_rows = 1
    ELSE own_rows > 1 OR other_rows > 1
  END
UNION ALL
SELECT m.comparison_id, 'old', m.old_uid, 'relation_contradicts_register'
FROM stop_match m
JOIN known o ON o.comparison_id = m.comparison_id AND o.side = 'old' AND o.stop_uid = m.old_uid
JOIN known n ON n.comparison_id = m.comparison_id AND n.side = 'new' AND n.stop_uid = m.new_uid
LEFT JOIN matching_rule r ON r.comparison_id = m.comparison_id
WHERE r.comparison_id IS NULL
  OR (m.relation = 'renamed' AND o.name = n.name)
  OR (m.relation = 'same' AND o.name <> n.name)
  OR (
    m.relation IN ('same', 'renamed', 'moved')
    AND (m.relation = 'moved') <> (sqrt(power(o.e_lv95 - n.e_lv95, 2) + power(o.n_lv95 - n.n_lv95, 2)) > r.moved_over_m)
  )
  OR (m.method = 'stop_number' AND o.stop_number IS DISTINCT FROM n.stop_number)
  OR (m.method = 'sloid' AND o.station_sloid IS DISTINCT FROM n.station_sloid)
  OR (m.method = 'stop_number' AND o.stop_number IS NULL)
  OR (m.method = 'sloid' AND o.station_sloid IS NULL)
  OR (
    m.method = 'atlas_successor'
    AND NOT EXISTS (
      FROM stop_successor s
      WHERE (s.from_number = o.stop_number AND s.to_number = n.stop_number)
        OR (s.from_number = n.stop_number AND s.to_number = o.stop_number)
    )
  )
ORDER BY ALL;
