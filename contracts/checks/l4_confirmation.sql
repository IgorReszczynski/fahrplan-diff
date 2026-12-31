SELECT y.old_feed_id, y.old_line_uid, y.draft_feed_id, y.confirmed_by, 'not_about_a_draft' AS problem
FROM line_confirmation y
LEFT JOIN timetable_snapshot s ON s.feed_id = y.draft_feed_id
WHERE s.role IS DISTINCT FROM 'draft'
UNION ALL
SELECT y.old_feed_id, y.old_line_uid, y.draft_feed_id, y.confirmed_by, 'older_than_the_draft'
FROM line_confirmation y
JOIN feed f ON f.feed_id = y.draft_feed_id
WHERE y.confirmed_on < f.published_on
UNION ALL
SELECT y.old_feed_id, y.old_line_uid, y.draft_feed_id, y.confirmed_by, 'no_reference_document'
FROM line_confirmation y
WHERE NOT EXISTS (FROM evidence e WHERE e.evidence_id = y.evidence_id AND e.side = 'reference')
UNION ALL
SELECT y.old_feed_id, y.old_line_uid, y.draft_feed_id, y.confirmed_by, 'replacement_contradicts_the_answer'
FROM line_confirmation y
LEFT JOIN line_replacement r USING (old_feed_id, old_line_uid, draft_feed_id, confirmed_by, confirmed_on)
GROUP BY ALL
HAVING bool_or(y.has_replacement) <> (count(r.public_name) > 0)
UNION ALL
SELECT r.old_feed_id, r.old_line_uid, r.draft_feed_id, r.confirmed_by, 'replacement_in_another_scope'
FROM line_replacement r
JOIN comparison c ON c.old_feed_id = r.old_feed_id AND c.new_feed_id = r.draft_feed_id
LEFT JOIN scope_line o ON o.comparison_id = c.comparison_id AND o.side = 'old' AND o.line_uid = r.old_line_uid
LEFT JOIN scope_line n ON n.comparison_id = c.comparison_id AND n.side = 'new' AND n.line_uid = r.draft_line_uid
WHERE r.draft_line_uid IS NOT NULL AND o.scope_id IS DISTINCT FROM n.scope_id
UNION ALL
SELECT r.old_feed_id, r.old_line_uid, r.draft_feed_id, r.confirmed_by, 'replacement_without_a_trip'
FROM line_replacement r
WHERE r.draft_line_uid IS NOT NULL
  AND NOT EXISTS (
    FROM pattern p
    JOIN trip t USING (feed_id, pattern_uid)
    JOIN service_day d USING (feed_id, service_uid)
    WHERE p.feed_id = r.draft_feed_id AND p.line_uid = r.draft_line_uid
  )
UNION ALL
SELECT y.old_feed_id, y.old_line_uid, y.draft_feed_id, y.confirmed_by, 'operator_of_another_line'
FROM line_confirmation y
JOIN line l ON l.feed_id = y.old_feed_id AND l.line_uid = y.old_line_uid
WHERE y.operator_id <> l.operator_id
UNION ALL
SELECT c.old_feed_id, v.old_line_uid, c.new_feed_id, NULL, 'complete_without_its_confirmation'
FROM coverage v
JOIN comparison c USING (comparison_id)
LEFT JOIN timetable_snapshot s ON s.feed_id = c.new_feed_id
WHERE v.status = 'complete' AND coalesce(s.role, 'draft') = 'draft'
  AND NOT EXISTS (
    FROM line_confirmation y
    WHERE y.old_feed_id = c.old_feed_id AND y.old_line_uid = v.old_line_uid AND y.draft_feed_id = c.new_feed_id AND y.evidence_id = v.evidence_id
  )
ORDER BY ALL;
