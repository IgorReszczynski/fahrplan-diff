WITH seen AS (
  SELECT
    m.comparison_id, m.match_id,
    EXISTS (FROM skipped_call k WHERE k.comparison_id = m.comparison_id AND k.match_id = m.match_id AND k.side = 'old') AS skips_old,
    EXISTS (FROM skipped_call k WHERE k.comparison_id = m.comparison_id AND k.match_id = m.match_id AND k.side = 'new') AS skips_new,
    EXISTS (FROM matched_call k WHERE k.comparison_id = m.comparison_id AND k.match_id = m.match_id AND NOT k.same_times) AS other_times,
    EXISTS (FROM matched_call k WHERE k.comparison_id = m.comparison_id AND k.match_id = m.match_id AND NOT k.same_use) AS other_use
  FROM trip_match m
  ANTI JOIN residual r USING (comparison_id, match_id)
  WHERE m.relation = 'changed'
),
named AS (
  SELECT x.comparison_id, x.match_id, list(DISTINCT e.type::TEXT) AS types
  FROM event_match x
  JOIN change_event e USING (comparison_id, event_id)
  GROUP BY x.comparison_id, x.match_id
),
judged AS (
  SELECT s.*, coalesce(n.types, []) AS types
  FROM seen s
  LEFT JOIN named n USING (comparison_id, match_id)
)
SELECT comparison_id, match_id, 'skipped_stop_that_no_event_names' AS problem
FROM judged
WHERE skips_old AND NOT list_has_any(types, ['call_removed', 'not_in_draft'])
UNION ALL
SELECT comparison_id, match_id, 'added_stop_that_no_event_names'
FROM judged
WHERE skips_new AND NOT list_contains(types, 'call_added')
UNION ALL
SELECT comparison_id, match_id, 'other_times_that_no_event_names'
FROM judged
WHERE other_times AND NOT list_has_any(types, ['trip_shifted', 'trip_faster', 'trip_slower', 'trip_replaced', 'nearest_trip_differs'])
UNION ALL
SELECT comparison_id, match_id, 'other_use_that_no_event_names'
FROM judged
WHERE other_use AND NOT list_has_any(types, ['call_use_changed', 'nearest_trip_differs'])
ORDER BY ALL;
