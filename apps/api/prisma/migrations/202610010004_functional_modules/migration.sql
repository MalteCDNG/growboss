-- Rename known module identifiers only. Historical values, timestamps,
-- calibration data, enabled flags and the installation marker stay unchanged.
-- The temporary functions exist only while this data migration runs.
CREATE FUNCTION pg_temp.growboss_functional_identifier(value TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT COALESCE((
    SELECT replacement || substring(value FROM length(legacy) + 1)
    FROM (VALUES
      ('aquion', 'irrigation'),
      ('luxon', 'lighting'),
      ('climation', 'climate'),
      ('nutrion', 'nutrients')
    ) AS mapping(legacy, replacement)
    WHERE value = legacy OR value LIKE legacy || '.%'
  ), value);
$$;

CREATE FUNCTION pg_temp.growboss_functional_json(value JSONB)
RETURNS JSONB LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE
  result JSONB;
BEGIN
  CASE jsonb_typeof(value)
    WHEN 'string' THEN
      RETURN to_jsonb(pg_temp.growboss_functional_identifier(value #>> '{}'));
    WHEN 'array' THEN
      SELECT COALESCE(jsonb_agg(pg_temp.growboss_functional_json(item) ORDER BY position), '[]'::jsonb)
      INTO result FROM jsonb_array_elements(value) WITH ORDINALITY AS entries(item, position);
      RETURN result;
    WHEN 'object' THEN
      SELECT COALESCE(jsonb_object_agg(key, pg_temp.growboss_functional_json(item)), '{}'::jsonb)
      INTO result FROM jsonb_each(value) AS entries(key, item);
      RETURN result;
    ELSE RETURN value;
  END CASE;
END;
$$;

UPDATE "Node"
SET "capabilities" = ARRAY(
  SELECT pg_temp.growboss_functional_identifier(capability)
  FROM unnest("Node"."capabilities") WITH ORDINALITY AS entries(capability, position)
  ORDER BY position
)
WHERE EXISTS (
  SELECT 1 FROM unnest("Node"."capabilities") AS entries(capability)
  WHERE pg_temp.growboss_functional_identifier(capability) <> capability
);

UPDATE "Device"
SET "type" = pg_temp.growboss_functional_identifier("type"),
    "name" = CASE WHEN "name" = "type"
      THEN pg_temp.growboss_functional_identifier("type") ELSE "name" END
WHERE pg_temp.growboss_functional_identifier("type") <> "type";

UPDATE "AutomationRule"
SET "module" = pg_temp.growboss_functional_identifier("module"),
    "action" = pg_temp.growboss_functional_json("action")
WHERE pg_temp.growboss_functional_identifier("module") <> "module"
   OR pg_temp.growboss_functional_json("action") <> "action";

UPDATE "AuditEvent"
SET "module" = pg_temp.growboss_functional_identifier("module"),
    "details" = pg_temp.growboss_functional_json("details")
WHERE pg_temp.growboss_functional_identifier("module") <> "module"
   OR pg_temp.growboss_functional_json("details") <> "details";

DROP FUNCTION pg_temp.growboss_functional_json(JSONB);
DROP FUNCTION pg_temp.growboss_functional_identifier(TEXT);
