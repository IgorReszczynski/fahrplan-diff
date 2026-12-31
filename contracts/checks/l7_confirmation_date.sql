SELECT y.old_feed_id, y.old_line_uid, y.confirmed_by, y.confirmed_on, r.published_on AS last_release
FROM line_confirmation y
JOIN (SELECT max(published_on) AS published_on FROM data_release) r ON y.confirmed_on > r.published_on
ORDER BY ALL;
