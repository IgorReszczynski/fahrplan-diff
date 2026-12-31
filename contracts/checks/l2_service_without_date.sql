WITH used AS (
  SELECT feed_id, service_uid FROM trip
  UNION
  SELECT feed_id, service_uid FROM trip_link
  UNION
  SELECT feed_id, service_uid FROM call_platform
  UNION
  SELECT feed_id, service_uid FROM service_day
)
SELECT u.feed_id, u.service_uid
FROM used u
JOIN feed f USING (feed_id)
LEFT JOIN service_day d
  ON d.feed_id = u.feed_id AND d.service_uid = u.service_uid AND d.date BETWEEN f.valid_from AND f.valid_to
GROUP BY u.feed_id, u.service_uid
HAVING count(d.date) = 0
ORDER BY u.feed_id, u.service_uid;
