WITH part AS (
  SELECT
    m.*, c.old_feed_id, c.new_feed_id,
    EXISTS (FROM call x WHERE x.feed_id = c.old_feed_id AND x.trip_uid = m.old_uid AND (x.seq < m.old_from_seq OR x.seq > m.old_to_seq)) AS old_is_a_part,
    EXISTS (FROM call x WHERE x.feed_id = c.new_feed_id AND x.trip_uid = m.new_uid AND (x.seq < m.new_from_seq OR x.seq > m.new_to_seq)) AS new_is_a_part,
    EXISTS (FROM skipped_call k WHERE k.comparison_id = m.comparison_id AND k.match_id = m.match_id AND k.side = 'old') AS skips_old,
    EXISTS (FROM skipped_call k WHERE k.comparison_id = m.comparison_id AND k.match_id = m.match_id AND k.side = 'new') AS skips_new,
    EXISTS (FROM matched_call k WHERE k.comparison_id = m.comparison_id AND k.match_id = m.match_id AND NOT k.same_times) AS other_times,
    EXISTS (FROM matched_call k WHERE k.comparison_id = m.comparison_id AND k.match_id = m.match_id AND NOT k.same_use) AS other_use
  FROM trip_match m
  JOIN comparison c USING (comparison_id)
),
judged AS (
  SELECT
    e.comparison_id, e.event_id, e.type, p.match_id,
    p.method <> 'interval_in_one_feed' AND CASE e.type
      WHEN 'trip_removed' THEN p.relation = 'only_old' AND NOT p.old_is_a_part
      WHEN 'trip_shortened' THEN p.relation = 'only_old' AND p.old_is_a_part
      WHEN 'trip_added' THEN p.relation = 'only_new' AND NOT p.new_is_a_part
      WHEN 'trip_extended' THEN p.relation = 'only_new' AND p.new_is_a_part
      WHEN 'trip_dates_moved' THEN p.relation IN ('only_old', 'only_new')
      WHEN 'trip_replaced' THEN p.method = 'replaced'
      WHEN 'trip_shifted' THEN p.method IN ('assignment', 'interval') AND p.other_times
      WHEN 'trip_faster' THEN p.method IN ('assignment', 'interval') AND p.other_times
      WHEN 'trip_slower' THEN p.method IN ('assignment', 'interval') AND p.other_times
      WHEN 'call_use_changed' THEN p.other_use
      WHEN 'nearest_trip_differs' THEN p.relation = 'changed'
      WHEN 'call_removed' THEN p.skips_old
      WHEN 'call_added' THEN p.skips_new
      WHEN 'line_removed' THEN p.relation = 'only_old'
      WHEN 'line_added' THEN p.relation = 'only_new'
      WHEN 'not_in_draft' THEN p.relation = 'only_old' OR p.skips_old
      ELSE true
    END AS fits
  FROM change_event e
  JOIN event_match x USING (comparison_id, event_id)
  JOIN part p USING (comparison_id, match_id)
)
SELECT comparison_id, event_id, type, match_id, 'type_contradicts_match' AS problem
FROM judged
WHERE NOT fits
UNION ALL
SELECT e.comparison_id, e.event_id, e.type, NULL, 'trip_event_without_a_match'
FROM change_event e
ANTI JOIN event_match x USING (comparison_id, event_id)
WHERE e.type::TEXT LIKE 'trip_%' OR e.type::TEXT LIKE 'call_%' OR e.type IN ('nearest_trip_differs', 'not_in_draft')
UNION ALL
SELECT e.comparison_id, e.event_id, e.type, p.match_id, 'other_line_or_day_type'
FROM change_event e
JOIN event_match x USING (comparison_id, event_id)
JOIN part p USING (comparison_id, match_id)
JOIN day_group g USING (comparison_id, day_group_id)
LEFT JOIN trip t ON t.feed_id = p.old_feed_id AND t.trip_uid = p.old_uid
LEFT JOIN pattern pa ON pa.feed_id = t.feed_id AND pa.pattern_uid = t.pattern_uid
WHERE g.day_type <> e.day_type OR (p.old_uid IS NOT NULL AND pa.line_uid IS DISTINCT FROM e.old_line_uid)
UNION ALL
SELECT DISTINCT e.comparison_id, e.event_id, e.type, NULL, 'line_match_in_this_scope_is_uncertain'
FROM change_event e
JOIN event_match x USING (comparison_id, event_id)
JOIN trip_match m USING (comparison_id, match_id)
JOIN day_group g USING (comparison_id, day_group_id)
JOIN scope_line s USING (comparison_id, scope_id)
JOIN line_match l
  ON l.comparison_id = s.comparison_id AND s.line_uid = CASE s.side WHEN 'old' THEN l.old_uid ELSE l.new_uid END
WHERE NOT l.certain
UNION ALL
SELECT e.comparison_id, e.event_id, e.type, NULL, 'through_service_without_its_link'
FROM change_event e
JOIN comparison c USING (comparison_id)
WHERE e.type IN ('through_running_removed', 'through_running_added')
  AND NOT EXISTS (
    FROM trip_link k
    WHERE CASE e.type
      WHEN 'through_running_removed' THEN k.feed_id = c.old_feed_id AND e.old_ref IN (k.from_trip_uid, k.to_trip_uid)
      ELSE k.feed_id = c.new_feed_id AND e.new_ref IN (k.from_trip_uid, k.to_trip_uid)
    END
  )
UNION ALL
SELECT e.comparison_id, e.event_id, e.type, p.match_id, 'names_a_trip_that_is_not_certain'
FROM change_event e
JOIN event_match x USING (comparison_id, event_id)
JOIN part p USING (comparison_id, match_id)
WHERE NOT p.counterpart_certain AND (e.old_ref = p.old_uid OR e.new_ref = p.new_uid)
UNION ALL
SELECT e.comparison_id, e.event_id, e.type, NULL, 'register_contradicts_event'
FROM change_event e
LEFT JOIN stop_match s
  ON s.comparison_id = e.comparison_id
  AND CASE WHEN e.type = 'stop_opened' THEN s.new_uid = e.new_ref ELSE s.old_uid = e.old_stop_uid END
LEFT JOIN line_match l
  ON l.comparison_id = e.comparison_id
  AND CASE WHEN e.type = 'line_added' THEN l.new_uid = e.new_ref ELSE l.old_uid = e.old_line_uid END
WHERE NOT coalesce(
  CASE e.type
    WHEN 'stop_closed' THEN s.relation = 'only_old'
    WHEN 'stop_opened' THEN s.relation = 'only_new'
    WHEN 'stop_moved' THEN s.relation = 'moved'
    WHEN 'stop_renamed' THEN s.relation IN ('renamed', 'moved')
    WHEN 'line_removed' THEN l.relation = 'only_old' AND l.certain
    WHEN 'line_added' THEN l.relation = 'only_new' AND l.certain
    WHEN 'line_renumbered' THEN l.relation = 'renumbered' AND l.certain
    ELSE true
  END,
  false
)
ORDER BY ALL;
