WITH needed AS (
  SELECT e.comparison_id, e.event_id, e.evidence_id, 'old' AS side, c.old_feed_id AS feed_id
  FROM change_event e JOIN comparison c USING (comparison_id)
  WHERE e.old_ref IS NOT NULL
  UNION ALL
  SELECT e.comparison_id, e.event_id, e.evidence_id, 'new', c.new_feed_id
  FROM change_event e JOIN comparison c USING (comparison_id)
  WHERE e.new_ref IS NOT NULL
)
SELECT n.comparison_id, n.event_id, n.side
FROM needed n
JOIN feed f USING (feed_id)
ANTI JOIN evidence v ON v.evidence_id = n.evidence_id AND v.side = n.side AND v.source_file_hash = f.source_file_hash
ORDER BY ALL;
