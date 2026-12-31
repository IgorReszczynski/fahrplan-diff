WITH moved AS (
  SELECT
    s.comparison_id, s.ref_date, s.joint_stop_shift_m, m.old_uid, m.new_uid,
    op.place_id AS old_place, np.place_id AS new_place,
    sqrt(power(o.e_lv95 - n.e_lv95, 2) + power(o.n_lv95 - n.n_lv95, 2)) AS shift_m
  FROM municipal_status s
  JOIN comparison c USING (comparison_id)
  JOIN stop_match m USING (comparison_id)
  JOIN stop o ON o.feed_id = c.old_feed_id AND o.stop_uid = m.old_uid
  JOIN stop n ON n.feed_id = c.new_feed_id AND n.stop_uid = m.new_uid
  JOIN stop_place op
    ON op.comparison_id = s.comparison_id AND op.ref_date = s.ref_date
    AND op.feed_id = o.feed_id AND op.stop_uid = o.stop_uid
  JOIN stop_place np
    ON np.comparison_id = s.comparison_id AND np.ref_date = s.ref_date
    AND np.feed_id = n.feed_id AND np.stop_uid = n.stop_uid
)
SELECT comparison_id, ref_date, old_uid, new_uid, old_place, new_place, shift_m
FROM moved
WHERE old_place <> new_place AND shift_m <= joint_stop_shift_m
ORDER BY ALL;
