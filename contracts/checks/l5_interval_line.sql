SELECT DISTINCT i.comparison_id, i.line_side, i.line_uid, 'single_trips_reported_as_an_interval' AS problem
FROM interval_service i
ANTI JOIN interval_line v USING (comparison_id, line_side, line_uid)
ORDER BY ALL;
