WITH clock AS (
  SELECT 'municipality_metric' AS source, comparison_id, ref_date, bfs_nr, metric, unnest([old_value, new_value]) AS value_s
  FROM municipality_metric WHERE metric IN ('first_departure', 'last_departure')
  UNION ALL
  SELECT 'place_metric', comparison_id, ref_date, bfs_nr, metric, unnest([old_value, new_value])
  FROM place_metric WHERE metric IN ('first_direct', 'last_direct')
  UNION ALL
  SELECT 'interval_service', comparison_id, ref_date, bfs_nr, metric, unnest([old_value, new_value])
  FROM interval_service WHERE metric IN ('operating_start', 'operating_end')
)
SELECT clock.*, s.day_cut_s
FROM clock
JOIN municipal_status s USING (comparison_id, ref_date)
WHERE value_s < s.day_cut_s OR value_s >= s.day_cut_s + 86400
ORDER BY ALL;
