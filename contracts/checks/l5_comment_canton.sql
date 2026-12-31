SELECT DISTINCT s.comparison_id, m.canton, f.timetable_year, scope.line_scope
FROM municipal_status s
JOIN comparison c ON c.comparison_id = s.comparison_id AND c.purpose = 'consultation'
JOIN feed f ON f.feed_id = c.new_feed_id
JOIN municipality m ON m.ref_date = s.ref_date
CROSS JOIN (VALUES ('regional'), ('long_distance')) AS scope (line_scope)
ANTI JOIN canton_procedure p
  ON p.canton = m.canton AND p.timetable_year = f.timetable_year AND p.line_scope = scope.line_scope
ORDER BY ALL;
