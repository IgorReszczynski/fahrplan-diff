SELECT feed_id, format, format_version
FROM feed
WHERE schema_date IS NULL
ORDER BY feed_id;
