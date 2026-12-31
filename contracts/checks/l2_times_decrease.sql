WITH ordered AS (
  SELECT
    feed_id,
    trip_uid,
    seq,
    coalesce(arr_s, dep_s) AS earliest,
    max(coalesce(dep_s, arr_s)) OVER (
      PARTITION BY feed_id, trip_uid ORDER BY seq ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
    ) AS latest_before
  FROM call
)
SELECT feed_id, trip_uid, seq, latest_before, earliest
FROM ordered
WHERE earliest < latest_before
ORDER BY feed_id, trip_uid, seq;
