SELECT feed_id, stop_uid, stop_number, station_sloid
FROM stop
WHERE station_sloid IS NOT NULL
  AND station_sloid IS DISTINCT FROM 'ch:1:sloid:' || CASE
    WHEN stop_number BETWEEN 8500000 AND 8599999 THEN stop_number - 8500000
    ELSE stop_number
  END::TEXT
ORDER BY feed_id, stop_uid;
