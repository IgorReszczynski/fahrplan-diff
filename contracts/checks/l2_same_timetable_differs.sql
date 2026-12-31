SELECT
  p.feed_a,
  p.feed_b,
  coalesce(a.date, b.date) AS date,
  coalesce(a.content_key, b.content_key) AS content_key,
  coalesce(a.journeys, 0) AS journeys_a,
  coalesce(b.journeys, 0) AS journeys_b
FROM same_timetable p
CROSS JOIN LATERAL (
  SELECT date, content_key FROM journey_day WHERE feed_id IN (p.feed_a, p.feed_b) GROUP BY date, content_key
) k
LEFT JOIN journey_day a ON a.feed_id = p.feed_a AND a.date = k.date AND a.content_key = k.content_key
LEFT JOIN journey_day b ON b.feed_id = p.feed_b AND b.date = k.date AND b.content_key = k.content_key
WHERE coalesce(a.journeys, 0) <> coalesce(b.journeys, 0)
ORDER BY p.feed_a, p.feed_b, date, content_key;
