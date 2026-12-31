WITH dated AS (
  SELECT k.feed_id, k.from_trip_uid, k.to_trip_uid, k.service_uid, k.kind, d.date
  FROM trip_link k
  JOIN service_day d USING (feed_id, service_uid)
),
counted AS (
  SELECT
    feed_id,
    from_trip_uid,
    to_trip_uid,
    service_uid,
    kind,
    count(*) OVER (PARTITION BY feed_id, from_trip_uid, date) AS successors,
    count(*) OVER (PARTITION BY feed_id, to_trip_uid, date) AS predecessors
  FROM dated
)
SELECT feed_id, from_trip_uid, to_trip_uid, service_uid, kind, count(*) AS dates
FROM counted
WHERE (kind = 'split' AND successors = 1)
  OR (kind = 'join' AND predecessors = 1)
  OR (kind = 'through' AND (successors > 1 OR predecessors > 1))
GROUP BY feed_id, from_trip_uid, to_trip_uid, service_uid, kind
ORDER BY feed_id, from_trip_uid, to_trip_uid, service_uid;
