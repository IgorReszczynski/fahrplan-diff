SELECT o.claim_comparison_id, o.truth_comparison_id, o.old_line_uid
FROM draft_outcome o
JOIN comparison claim ON claim.comparison_id = o.claim_comparison_id
JOIN comparison truth ON truth.comparison_id = o.truth_comparison_id
LEFT JOIN timetable_snapshot cs ON cs.feed_id = claim.new_feed_id
LEFT JOIN timetable_snapshot ts ON ts.feed_id = truth.new_feed_id
WHERE claim.old_feed_id <> truth.old_feed_id
  OR claim.purpose <> 'consultation'
  OR truth.purpose <> 'annual_change'
  OR cs.role IS DISTINCT FROM 'draft'
  OR coalesce(ts.role, 'draft') = 'draft'
  OR cs.timetable_year IS DISTINCT FROM ts.timetable_year
ORDER BY ALL;
