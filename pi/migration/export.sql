-- Run with psql -X -qAt, after all controller processes have stopped.
-- FETCH_COUNT uses a cursor so even a multi-year history is streamed.
\set ON_ERROR_STOP on
\set FETCH_COUNT 256
\pset pager off
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL client_encoding = 'UTF8';
SET LOCAL TIME ZONE 'UTC';
SELECT '["growboss-pi",1]';

SELECT json_build_array('profiles', key, definition, "archivedAt")
FROM public."PlantProfile" ORDER BY "createdAt";
SELECT json_build_array('nodes', id, "nodeKey", "displayName", "firmwareVersion",
                        "lastSeenAt", capabilities, board, hardware, "archivedAt")
FROM public."Node";
SELECT json_build_array('devices', id, "nodeId", "deviceKey", type, category, name,
                        metadata->'calibrationMlPerSecond')
FROM public."Device";
SELECT json_build_array('plants', id, name, species, "profileKey", "nodeId", "archivedAt")
FROM public."Plant" ORDER BY "createdAt";
SELECT json_build_array('irrigation', id, "commandId", "plantId", "nodeId", "requestedMl",
                        "actualMl", source, status, "startedAt", "sentAt", "completedAt",
                        "maxDurationSeconds", "expiresAt", "ruleId")
FROM public."IrrigationEvent";
SELECT json_build_array('schedules', id, "plantId", "startTime", "endTime",
                        "brightnessPercent", timezone, "updatedAt")
FROM public."LightSchedule";
SELECT json_build_array('rules', id, "plantId", name, module, "condition", action,
                        "cooldownSeconds", "lastTriggeredAt", "createdAt", "updatedAt")
FROM public."AutomationRule" ORDER BY "createdAt";
SELECT json_build_array('audit', id, "timestamp", module, event, "plantId", "nodeId",
                        "commandId", "ruleId", details)
FROM public."AuditEvent";
SELECT json_build_array('builds', id, "requestId", "nodeId", board, "requestKind",
                        "createdAt", "finishedAt")
FROM public."FirmwareBuild";
SELECT json_build_array('setup', "completedAt")
FROM public."SetupState" WHERE id='installation';
SELECT json_build_array('readings', id, "timestamp", "nodeId", "deviceId", measurement, value, unit)
FROM public."SensorReading";

-- Independent totals detect missing or extra lines as well as a truncated export.
SELECT json_build_array('counts', json_build_object(
  'profiles', (SELECT count(*) FROM public."PlantProfile"),
  'nodes', (SELECT count(*) FROM public."Node"),
  'devices', (SELECT count(*) FROM public."Device"),
  'plants', (SELECT count(*) FROM public."Plant"),
  'irrigation', (SELECT count(*) FROM public."IrrigationEvent"),
  'schedules', (SELECT count(*) FROM public."LightSchedule"),
  'rules', (SELECT count(*) FROM public."AutomationRule"),
  'audit', (SELECT count(*) FROM public."AuditEvent"),
  'builds', (SELECT count(*) FROM public."FirmwareBuild"),
  'setup', (SELECT count(*) FROM public."SetupState" WHERE id='installation'),
  'readings', (SELECT count(*) FROM public."SensorReading")
));
COMMIT;
SELECT '["complete"]';
