SET VARIABLE evidence_query = (
  SELECT string_agg(format('SELECT ''{0}'' AS source, evidence_id FROM {0}', table_name), ' UNION ALL ' ORDER BY table_name)
  FROM duckdb_columns()
  WHERE column_name = 'evidence_id' AND table_name <> 'evidence' AND NOT internal
);

SELECT DISTINCT source, evidence_id
FROM query(getvariable('evidence_query'))
ANTI JOIN evidence USING (evidence_id)
ORDER BY ALL;
