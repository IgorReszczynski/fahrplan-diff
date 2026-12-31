WITH matched AS (
  SELECT m.*, c.segment_overlap, c.shared_trips, coalesce(c.same_route_key, false) AS same_route_key, r.min_line_overlap, r.min_line_margin
  FROM line_match m
  LEFT JOIN line_candidate c USING (comparison_id, old_uid, new_uid)
  LEFT JOIN matching_rule r USING (comparison_id)
  WHERE m.certain
),
judged AS (
  SELECT
    m.comparison_id, m.old_uid, m.new_uid, m.relation, m.method,
    any_value(m.segment_overlap) AS overlap,
    any_value(m.shared_trips) AS trips,
    any_value(m.same_route_key) AS same_key,
    any_value(m.min_line_overlap) AS min_overlap,
    any_value(m.min_line_margin) AS min_margin,
    coalesce(max(other.segment_overlap), 0) AS best_other_overlap,
    coalesce(max(other.shared_trips), 0) AS best_other_trips,
    coalesce(bool_or(other.same_route_key), false) AS key_points_elsewhere
  FROM matched m
  LEFT JOIN line_candidate other
    ON other.comparison_id = m.comparison_id
    AND (other.old_uid = m.old_uid OR other.new_uid = m.new_uid)
    AND (other.old_uid IS DISTINCT FROM m.old_uid OR other.new_uid IS DISTINCT FROM m.new_uid)
    AND NOT EXISTS (
      FROM line_match part
      WHERE part.comparison_id = m.comparison_id AND part.old_uid = other.old_uid AND part.new_uid = other.new_uid
        AND part.relation = m.relation AND part.relation IN ('split', 'merged')
    )
  GROUP BY ALL
),
size AS (
  SELECT
    comparison_id, old_uid, new_uid, relation,
    count(*) OVER (PARTITION BY comparison_id, old_uid) AS old_rows,
    count(*) OVER (PARTITION BY comparison_id, new_uid) AS new_rows
  FROM line_match
)
SELECT comparison_id, old_uid, new_uid, 'ended_or_new_with_a_likely_counterpart' AS problem
FROM judged
WHERE relation IN ('only_old', 'only_new') AND NOT coalesce(best_other_overlap < min_overlap AND NOT key_points_elsewhere, false)
UNION ALL
SELECT comparison_id, old_uid, new_uid, 'too_little_overlap'
FROM judged
WHERE relation NOT IN ('only_old', 'only_new') AND NOT coalesce(overlap >= min_overlap, false)
UNION ALL
SELECT comparison_id, old_uid, new_uid, 'close_second_line'
FROM judged
WHERE relation NOT IN ('only_old', 'only_new')
  AND NOT CASE method
    WHEN 'overlap' THEN coalesce(overlap - best_other_overlap >= min_margin, false)
    WHEN 'route_key_and_trips' THEN coalesce(same_key AND trips > best_other_trips, false)
    ELSE method = 'manual'
  END
UNION ALL
SELECT comparison_id, old_uid, new_uid, 'route_key_points_to_another_line'
FROM judged
WHERE method IN ('overlap', 'route_key_and_trips') AND NOT same_key AND key_points_elsewhere
UNION ALL
SELECT m.comparison_id, m.old_uid, m.new_uid, 'relation_contradicts_count'
FROM matched m
JOIN size s
  ON s.comparison_id = m.comparison_id AND s.old_uid IS NOT DISTINCT FROM m.old_uid AND s.new_uid IS NOT DISTINCT FROM m.new_uid
WHERE m.relation NOT IN ('only_old', 'only_new')
  AND CASE m.relation
    WHEN 'split' THEN s.old_rows = 1 OR s.new_rows > 1
    WHEN 'merged' THEN s.old_rows > 1 OR s.new_rows = 1
    ELSE s.old_rows > 1 OR s.new_rows > 1
  END
ORDER BY ALL;
