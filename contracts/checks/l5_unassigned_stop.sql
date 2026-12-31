WITH side AS (
  SELECT s.comparison_id, s.ref_date, unnest([c.old_feed_id, c.new_feed_id]) AS feed_id
  FROM municipal_status s
  JOIN comparison c USING (comparison_id)
),
expected AS (
  SELECT side.comparison_id, side.ref_date, feed_id, stop_uid, level
  FROM side
  JOIN stop USING (feed_id)
)
SELECT
  coalesce(e.comparison_id, p.comparison_id) AS comparison_id,
  coalesce(e.ref_date, p.ref_date) AS ref_date,
  coalesce(e.feed_id, p.feed_id) AS feed_id,
  coalesce(e.stop_uid, p.stop_uid) AS stop_uid,
  CASE
    WHEN e.stop_uid IS NULL THEN 'feed_not_in_comparison'
    WHEN e.level = 'platform' THEN 'platform_assigned'
    ELSE 'station_without_place'
  END AS problem
FROM expected e
FULL JOIN stop_place p
  ON p.comparison_id = e.comparison_id AND p.ref_date = e.ref_date
  AND p.feed_id = e.feed_id AND p.stop_uid = e.stop_uid
WHERE e.stop_uid IS NULL OR (e.level = 'station') = (p.stop_uid IS NULL)
ORDER BY ALL;
