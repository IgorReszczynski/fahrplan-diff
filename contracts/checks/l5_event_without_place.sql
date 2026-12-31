SELECT e.comparison_id, s.ref_date, e.event_id, e.type
FROM change_event e
JOIN municipal_status s USING (comparison_id)
ANTI JOIN event_place p ON p.comparison_id = e.comparison_id AND p.ref_date = s.ref_date AND p.event_id = e.event_id
ORDER BY ALL;
