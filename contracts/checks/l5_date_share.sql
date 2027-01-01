WITH result AS (
  SELECT
    'municipality_metric' AS source, comparison_id, ref_date, bfs_nr, day_type, metric AS item, comparable, reason,
    old_dates_holding / old_dates_total AS old_share, new_dates_holding / new_dates_total AS new_share
  FROM municipality_metric
  UNION ALL
  SELECT
    'place_metric', comparison_id, ref_date, bfs_nr, day_type, concat_ws(' ', place_id, direction, metric), comparable, reason,
    old_dates_holding / old_dates_total, new_dates_holding / new_dates_total
  FROM place_metric
  UNION ALL
  SELECT
    'place_wait', comparison_id, ref_date, bfs_nr, day_type, concat_ws(' ', place_id, direction, band), comparable, reason,
    old_dates_holding / old_dates_total, new_dates_holding / new_dates_total
  FROM place_wait
  UNION ALL
  SELECT
    'interval_service', comparison_id, ref_date, bfs_nr, day_type, concat_ws(' ', line_side, line_uid, metric), comparable, reason,
    old_dates_holding / old_dates_total, new_dates_holding / new_dates_total
  FROM interval_service
),
judged AS (
  SELECT
    r.source, r.comparison_id, r.ref_date, r.bfs_nr, r.day_type, r.item, r.comparable, r.reason, r.old_share, r.new_share,
    coalesce(r.old_share < s.min_date_share, false) OR coalesce(r.new_share < s.min_date_share, false) AS unstable
  FROM result r
  JOIN municipal_status s USING (comparison_id, ref_date)
)
SELECT *
FROM judged
WHERE (comparable AND unstable) OR (reason = 'differs_between_dates' AND NOT unstable)
ORDER BY ALL;
