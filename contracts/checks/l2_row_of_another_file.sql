WITH used AS (
  SELECT DISTINCT 'operator' AS source, feed_id, source_file_hash FROM operator
  UNION ALL
  SELECT DISTINCT 'stop', feed_id, source_file_hash FROM stop
  UNION ALL
  SELECT DISTINCT 'line', feed_id, source_file_hash FROM line
  UNION ALL
  SELECT DISTINCT 'trip', feed_id, source_file_hash FROM trip
  UNION ALL
  SELECT DISTINCT 'trip_frequency', feed_id, source_file_hash FROM trip_frequency
  UNION ALL
  SELECT DISTINCT 'trip_link', feed_id, source_file_hash FROM trip_link
  UNION ALL
  SELECT DISTINCT 'call', feed_id, source_file_hash FROM call
  UNION ALL
  SELECT DISTINCT 'call_platform', feed_id, source_file_hash FROM call_platform
  UNION ALL
  SELECT DISTINCT 'service_day', feed_id, source_file_hash FROM service_day
)
SELECT u.source, u.feed_id, u.source_file_hash
FROM used u
JOIN feed f USING (feed_id)
WHERE u.source_file_hash <> f.source_file_hash
ORDER BY ALL;
