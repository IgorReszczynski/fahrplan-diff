SELECT s.*, f.kind, f.published_on
FROM timetable_snapshot s
JOIN feed f USING (feed_id)
WHERE f.timetable_year <> s.timetable_year
  OR f.format <> s.format
  OR (s.role = 'draft') <> (f.kind = 'draft')
  OR (s.role = 'draft' AND f.published_on >= s.definitive_on)
  OR (s.role <> 'draft' AND f.published_on < s.definitive_on)
  OR (s.role <> 'draft' AND f.published_on >= s.starts_on)
ORDER BY ALL;
