SELECT source_file_hash, list(feed_id ORDER BY feed_id) AS feeds
FROM feed
GROUP BY source_file_hash
HAVING count(DISTINCT (timetable_year, kind, format)) > 1
ORDER BY ALL;
