WITH shown AS (
  SELECT 'municipality_metric' AS source, comparison_id, bfs_nr, evidence_id, old_state = 'value' AS needs_old, new_state = 'value' AS needs_new
  FROM municipality_metric
  UNION ALL
  SELECT 'place_metric', comparison_id, bfs_nr, evidence_id, old_state = 'value', new_state = 'value' FROM place_metric
  UNION ALL
  SELECT 'place_wait', comparison_id, bfs_nr, evidence_id, old_state = 'value', new_state = 'value' FROM place_wait
  UNION ALL
  SELECT 'interval_service', comparison_id, bfs_nr, evidence_id, old_state = 'value', new_state = 'value' FROM interval_service
  UNION ALL
  SELECT
    'direct_destination', comparison_id, bfs_nr, evidence_id,
    coalesce(old_dates_served > 0, false), coalesce(new_dates_served > 0, false)
  FROM direct_destination
),
needed AS (
  SELECT source, comparison_id, bfs_nr, evidence_id, 'old' AS side FROM shown WHERE needs_old
  UNION ALL
  SELECT source, comparison_id, bfs_nr, evidence_id, 'new' FROM shown WHERE needs_new
)
SELECT DISTINCT n.*
FROM needed n
JOIN comparison c USING (comparison_id)
JOIN feed f ON f.feed_id = CASE n.side WHEN 'old' THEN c.old_feed_id ELSE c.new_feed_id END
ANTI JOIN evidence e
  ON e.evidence_id = n.evidence_id AND e.side = n.side AND e.source_file_hash = f.source_file_hash
ORDER BY ALL;
