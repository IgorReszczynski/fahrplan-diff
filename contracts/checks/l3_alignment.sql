WITH matched AS (
  SELECT
    comparison_id, match_id,
    bool_and(same_station) AS same_stations,
    bool_and(same_times AND same_use) AS same_calls,
    min(old_seq) AS old_first, max(old_seq) AS old_last,
    min(new_seq) AS new_first, max(new_seq) AS new_last
  FROM matched_call
  GROUP BY comparison_id, match_id
),
skipped AS (
  SELECT comparison_id, match_id, count(*) AS calls FROM skipped_call GROUP BY comparison_id, match_id
)
SELECT comparison_id, match_id, 'facing_calls_at_different_stations' AS problem
FROM matched
WHERE NOT same_stations
UNION ALL
SELECT m.comparison_id, m.match_id, 'relation_contradicts_calls'
FROM trip_match m
LEFT JOIN matched c USING (comparison_id, match_id)
LEFT JOIN skipped s USING (comparison_id, match_id)
WHERE m.relation IN ('same', 'changed') AND (m.relation = 'same') <> (coalesce(c.same_calls, false) AND s.calls IS NULL)
UNION ALL
SELECT m.comparison_id, m.match_id, 'part_does_not_start_and_end_at_a_kept_call'
FROM trip_match m
LEFT JOIN matched c USING (comparison_id, match_id)
WHERE m.relation IN ('same', 'changed')
  AND (c.old_first, c.old_last, c.new_first, c.new_last) IS DISTINCT FROM (m.old_from_seq, m.old_to_seq, m.new_from_seq, m.new_to_seq)
UNION ALL
SELECT k.comparison_id, k.match_id, 'skipped_call_outside_its_part'
FROM skipped_call k
JOIN trip_match m USING (comparison_id, match_id)
WHERE m.relation NOT IN ('same', 'changed')
  OR NOT CASE k.side
    WHEN 'old' THEN k.seq > m.old_from_seq AND k.seq < m.old_to_seq
    ELSE k.seq > m.new_from_seq AND k.seq < m.new_to_seq
  END
ORDER BY ALL;
