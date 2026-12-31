WITH explained AS (
  SELECT comparison_id, match_id, count(*) AS events FROM event_match GROUP BY ALL
)
SELECT
  m.comparison_id, m.match_id, m.relation,
  CASE
    WHEN e.events IS NOT NULL AND r.match_id IS NOT NULL THEN 'explained_and_unexplained'
    WHEN m.relation = 'same' THEN 'event_without_a_change'
    ELSE 'change_without_event_or_residual'
  END AS problem
FROM trip_match m
LEFT JOIN explained e USING (comparison_id, match_id)
LEFT JOIN residual r USING (comparison_id, match_id)
WHERE (e.events IS NOT NULL AND r.match_id IS NOT NULL)
  OR (m.relation = 'same') <> (e.events IS NULL AND r.match_id IS NULL)
ORDER BY ALL;
