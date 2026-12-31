WITH line_operator AS (
  SELECT l.feed_id, l.line_uid, l.mode, coalesce(o.sboid, o.operator_id) AS operator_key
  FROM line l
  JOIN operator o USING (feed_id, operator_id)
  WHERE EXISTS (FROM pattern p JOIN trip t USING (feed_id, pattern_uid) WHERE p.feed_id = l.feed_id AND p.line_uid = l.line_uid)
),
matched AS (
  SELECT comparison_id, old_uid AS line_uid, bool_or(new_uid IS NOT NULL) AS has_counterpart, bool_and(certain) AS certain
  FROM line_match
  WHERE old_uid IS NOT NULL
  GROUP BY ALL
),
checked AS (
  SELECT
    c.comparison_id, lo.operator_key, lo.mode,
    sum(d.departures) AS kept,
    coalesce(sum(d.departures) FILTER (NOT d.in_draft), 0) AS kept_but_not_in_draft
  FROM comparison c
  JOIN feed target ON target.feed_id = c.new_feed_id
  JOIN draft_outcome d ON d.in_final
  JOIN comparison past ON past.comparison_id = d.claim_comparison_id
  JOIN feed past_draft ON past_draft.feed_id = past.new_feed_id AND past_draft.timetable_year < target.timetable_year
  JOIN line_operator lo ON lo.feed_id = past.old_feed_id AND lo.line_uid = d.old_line_uid
  GROUP BY ALL
),
absent AS (
  SELECT c.comparison_id, p.operator_key, count(*) FILTER (p.in_final AND NOT p.in_draft) AS years, bool_or(p.in_draft) AS seen_in_a_draft
  FROM comparison c
  JOIN feed target ON target.feed_id = c.new_feed_id
  JOIN draft_presence p ON p.timetable_year < target.timetable_year
  GROUP BY ALL
),
answer AS (
  SELECT DISTINCT ON (old_feed_id, old_line_uid, draft_feed_id, confirmed_by) *
  FROM line_confirmation
  ORDER BY confirmed_on DESC
),
confirmed AS (
  SELECT
    c.comparison_id, a.old_line_uid AS line_uid,
    bool_and(a.answer = 'as_drafted') AS as_drafted,
    bool_or(EXISTS (
      FROM line_replacement r
      WHERE r.old_feed_id = a.old_feed_id AND r.old_line_uid = a.old_line_uid AND r.draft_feed_id = a.draft_feed_id
        AND r.confirmed_by = a.confirmed_by AND r.confirmed_on = a.confirmed_on AND r.draft_line_uid IS NULL
    )) AS replacement_missing
  FROM comparison c
  JOIN answer a ON a.old_feed_id = c.old_feed_id AND a.draft_feed_id = c.new_feed_id
  GROUP BY ALL
),
operator_seen AS (
  SELECT DISTINCT feed_id, operator_key FROM line_operator
),
own AS (
  SELECT
    c.comparison_id, lo.line_uid, s.scope_id,
    CASE
      WHEN m.line_uid IS NULL OR NOT m.certain THEN 'line_match_uncertain'
      WHEN coalesce(snap.role, 'draft') <> 'draft' AND (m.has_counterpart OR z.feed_id IS NOT NULL) THEN 'complete'
      WHEN NOT m.has_counterpart
        AND coalesce(snap.role, 'draft') = 'draft'
        AND coalesce(a.years >= r.min_absent_years AND NOT a.seen_in_a_draft, false)
        AND z.feed_id IS NULL
        THEN 'absent_voluntary'
      WHEN NOT m.has_counterpart THEN 'absent_unexplained'
      WHEN y.replacement_missing THEN 'replacement_not_in_draft'
      WHEN y.as_drafted THEN 'complete'
      WHEN y.line_uid IS NOT NULL THEN 'trips_may_be_missing'
      WHEN lo.mode NOT IN ('bus', 'tram', 'metro', 'ship', 'cable_car', 'funicular') THEN 'trips_may_be_missing'
      WHEN coalesce(k.kept >= r.min_checked_departures AND k.kept_but_not_in_draft <= r.max_missing_share * k.kept, false) THEN 'unconfirmed'
      ELSE 'trips_may_be_missing'
    END AS status
  FROM comparison c
  JOIN line_operator lo ON lo.feed_id = c.old_feed_id
  LEFT JOIN timetable_snapshot snap ON snap.feed_id = c.new_feed_id
  LEFT JOIN coverage_rule r ON r.comparison_id = c.comparison_id
  LEFT JOIN matched m ON m.comparison_id = c.comparison_id AND m.line_uid = lo.line_uid
  LEFT JOIN scope_line s ON s.comparison_id = c.comparison_id AND s.side = 'old' AND s.line_uid = lo.line_uid
  LEFT JOIN operator_seen z ON z.feed_id = c.new_feed_id AND z.operator_key = lo.operator_key
  LEFT JOIN confirmed y ON y.comparison_id = c.comparison_id AND y.line_uid = lo.line_uid
  LEFT JOIN absent a ON a.comparison_id = c.comparison_id AND a.operator_key = lo.operator_key
  LEFT JOIN checked k ON k.comparison_id = c.comparison_id AND k.operator_key = lo.operator_key AND k.mode = lo.mode
),
expected AS (
  SELECT
    comparison_id, line_uid,
    CASE
      WHEN status <> 'complete' THEN status
      WHEN bool_or(status = 'line_match_uncertain') OVER scope THEN 'line_match_uncertain'
      ELSE 'complete'
    END AS status
  FROM own
  WINDOW scope AS (PARTITION BY comparison_id, scope_id)
)
SELECT e.comparison_id, e.line_uid, e.status AS status_by_rule, v.status AS status_written
FROM expected e
LEFT JOIN coverage v ON v.comparison_id = e.comparison_id AND v.old_line_uid = e.line_uid
WHERE v.status IS DISTINCT FROM e.status
ORDER BY ALL;
