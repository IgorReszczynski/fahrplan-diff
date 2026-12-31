SELECT
  c.comparison_id, o.stop_uid AS old_stop, n.stop_uid AS new_stop,
  CASE
    WHEN o.stop_number = n.stop_number THEN 'same_stop_number'
    WHEN o.station_sloid = n.station_sloid THEN 'same_sloid'
    WHEN o.name = n.name THEN 'same_name_nearby'
    ELSE 'listed_successor'
  END AS problem
FROM comparison c
JOIN stop_match gone ON gone.comparison_id = c.comparison_id AND gone.relation = 'only_old'
JOIN stop_match fresh ON fresh.comparison_id = c.comparison_id AND fresh.relation = 'only_new'
JOIN stop o ON o.feed_id = c.old_feed_id AND o.stop_uid = gone.old_uid
JOIN stop n ON n.feed_id = c.new_feed_id AND n.stop_uid = fresh.new_uid
JOIN matching_rule r ON r.comparison_id = c.comparison_id
LEFT JOIN stop_successor s
  ON (s.from_number = o.stop_number AND s.to_number = n.stop_number)
  OR (s.from_number = n.stop_number AND s.to_number = o.stop_number)
WHERE o.stop_number = n.stop_number
  OR o.station_sloid = n.station_sloid
  OR s.from_number IS NOT NULL
  OR (o.name = n.name AND sqrt(power(o.e_lv95 - n.e_lv95, 2) + power(o.n_lv95 - n.n_lv95, 2)) <= r.moved_over_m)
ORDER BY ALL;
