SELECT s.comparison_id, s.ref_date, s.as_of, max(m.ref_date) AS newer_edition
FROM municipal_status s
JOIN municipality m ON m.ref_date > s.ref_date AND m.ref_date <= s.as_of
GROUP BY ALL
ORDER BY ALL;
