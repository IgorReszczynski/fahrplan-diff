WITH pairs AS (
  SELECT p.comparison_id, p.scope_id, p.day_group_id, g.day_type, count(*) AS dates
  FROM date_pair p
  JOIN day_group g USING (comparison_id, day_group_id)
  GROUP BY ALL
),
touched AS (
  SELECT DISTINCT x.comparison_id, x.event_id, m.day_group_id
  FROM event_match x
  JOIN trip_match m USING (comparison_id, match_id)
),
affected AS (
  SELECT t.comparison_id, t.event_id, p.scope_id, p.day_type, sum(p.dates) AS dates
  FROM touched t
  JOIN pairs p USING (comparison_id, day_group_id)
  GROUP BY ALL
),
compared AS (
  SELECT comparison_id, scope_id, day_type, sum(dates) AS dates FROM pairs GROUP BY ALL
)
SELECT e.comparison_id, e.event_id, e.dates_affected, a.dates AS affected_by_pairs, e.dates_compared, c.dates AS compared_by_pairs
FROM change_event e
JOIN affected a USING (comparison_id, event_id)
JOIN compared c ON c.comparison_id = a.comparison_id AND c.scope_id = a.scope_id AND c.day_type = a.day_type
WHERE e.dates_affected <> a.dates OR e.dates_compared <> c.dates
ORDER BY ALL;
