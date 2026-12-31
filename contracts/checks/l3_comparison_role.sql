SELECT
  c.comparison_id, c.purpose,
  o.role AS old_role, o.timetable_year AS old_year,
  n.role AS new_role, n.timetable_year AS new_year
FROM comparison c
LEFT JOIN timetable_snapshot o ON o.feed_id = c.old_feed_id
LEFT JOIN timetable_snapshot n ON n.feed_id = c.new_feed_id
WHERE NOT coalesce(
  CASE c.purpose
    WHEN 'consultation' THEN o.role <> 'draft' AND n.role = 'draft' AND n.timetable_year = o.timetable_year + 1
    WHEN 'annual_change' THEN o.role <> 'draft' AND n.role <> 'draft' AND n.timetable_year = o.timetable_year + 1
    WHEN 'backtest' THEN o.role <> 'final_at_change' AND n.role <> 'draft' AND n.role <> o.role AND n.timetable_year = o.timetable_year
  END,
  false
)
ORDER BY ALL;
