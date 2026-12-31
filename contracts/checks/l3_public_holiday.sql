SELECT d.feed_id, d.calendar_id, k.canton, d.date, 'holiday_compared_like_a_normal_day' AS problem
FROM day_type_member d
JOIN calendar_canton k USING (calendar_id)
JOIN public_holiday h USING (canton, date)
WHERE d.day_type IN ('weekday', 'saturday')
UNION ALL
SELECT d.feed_id, d.calendar_id, NULL, d.date, 'excluded_as_a_holiday_that_no_list_names'
FROM day_type_member d
WHERE d.exclusion = 'public_holiday'
  AND NOT EXISTS (FROM calendar_canton k JOIN public_holiday h USING (canton) WHERE k.calendar_id = d.calendar_id AND h.date = d.date)
UNION ALL
SELECT d.feed_id, d.calendar_id, k.canton, d.date, 'list_without_the_national_day'
FROM day_type_member d
JOIN calendar_canton k USING (calendar_id)
ANTI JOIN public_holiday h ON h.canton = k.canton AND h.date = d.date
WHERE month(d.date) = 8 AND day(d.date) = 1
ORDER BY ALL;
