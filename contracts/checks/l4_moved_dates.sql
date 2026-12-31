WITH unmatched AS (
  SELECT m.comparison_id, m.match_id, m.relation, g.scope_id, g.day_type, list((s.new_uid, k.arr_s, k.dep_s) ORDER BY k.seq) AS calls
  FROM trip_match m
  JOIN day_group g USING (comparison_id, day_group_id)
  JOIN comparison c USING (comparison_id)
  JOIN call k ON k.feed_id = c.old_feed_id AND k.trip_uid = m.old_uid AND k.seq BETWEEN m.old_from_seq AND m.old_to_seq
  JOIN stop p ON p.feed_id = k.feed_id AND p.stop_uid = k.stop_uid
  LEFT JOIN stop_match s ON s.comparison_id = m.comparison_id AND s.old_uid = coalesce(p.parent_uid, p.stop_uid)
  WHERE m.relation = 'only_old'
  GROUP BY m.comparison_id, m.match_id, m.relation, g.scope_id, g.day_type
  UNION ALL
  SELECT m.comparison_id, m.match_id, m.relation, g.scope_id, g.day_type, list((coalesce(p.parent_uid, p.stop_uid), k.arr_s, k.dep_s) ORDER BY k.seq)
  FROM trip_match m
  JOIN day_group g USING (comparison_id, day_group_id)
  JOIN comparison c USING (comparison_id)
  JOIN call k ON k.feed_id = c.new_feed_id AND k.trip_uid = m.new_uid AND k.seq BETWEEN m.new_from_seq AND m.new_to_seq
  JOIN stop p ON p.feed_id = k.feed_id AND p.stop_uid = k.stop_uid
  WHERE m.relation = 'only_new'
  GROUP BY m.comparison_id, m.match_id, m.relation, g.scope_id, g.day_type
),
judged AS (
  SELECT u.*, o.match_id IS NOT NULL AS runs_on_other_dates
  FROM unmatched u
  SEMI JOIN event_match x USING (comparison_id, match_id)
  LEFT JOIN unmatched o
    ON o.comparison_id = u.comparison_id AND o.scope_id = u.scope_id AND o.day_type = u.day_type
    AND o.calls = u.calls AND o.relation <> u.relation
)
SELECT DISTINCT
  e.comparison_id, e.event_id,
  CASE WHEN j.runs_on_other_dates THEN 'moved_dates_called_a_loss_or_gain' ELSE 'moved_dates_without_both_sides' END AS problem
FROM judged j
JOIN event_match x USING (comparison_id, match_id)
JOIN change_event e USING (comparison_id, event_id)
WHERE (j.runs_on_other_dates AND e.type IN ('trip_removed', 'trip_added'))
  OR (NOT j.runs_on_other_dates AND e.type = 'trip_dates_moved')
ORDER BY ALL;
