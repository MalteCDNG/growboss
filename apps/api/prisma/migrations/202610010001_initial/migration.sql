-- CreateEnum
CREATE TYPE "NodeStatus" AS ENUM ('ONLINE', 'OFFLINE', 'DEGRADED', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "DeviceCategory" AS ENUM ('SENSOR', 'ACTUATOR');

-- CreateEnum
CREATE TYPE "IrrigationSource" AS ENUM ('MANUAL', 'AUTOMATION', 'SCHEDULE', 'API');

-- CreateEnum
CREATE TYPE "IrrigationStatus" AS ENUM ('PENDING', 'SENT', 'COMPLETED', 'FAILED', 'TIMED_OUT');

-- CreateTable
CREATE TABLE "Plant" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "species" TEXT NOT NULL,
    "profileKey" TEXT NOT NULL,
    "nodeId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Plant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Node" (
    "id" UUID NOT NULL,
    "nodeKey" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "firmwareVersion" TEXT,
    "lastSeenAt" TIMESTAMPTZ(3),
    "status" "NodeStatus" NOT NULL DEFAULT 'UNKNOWN',
    "capabilities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Node_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Device" (
    "id" UUID NOT NULL,
    "nodeId" UUID NOT NULL,
    "deviceKey" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "category" "DeviceCategory" NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "metadata" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "Device_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SensorReading" (
    "id" UUID NOT NULL,
    "timestamp" TIMESTAMPTZ(3) NOT NULL,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "nodeId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "measurement" TEXT NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "unit" TEXT NOT NULL,

    CONSTRAINT "SensorReading_pkey" PRIMARY KEY ("id","timestamp")
);

-- CreateTable
CREATE TABLE "IrrigationEvent" (
    "id" UUID NOT NULL,
    "commandId" UUID NOT NULL,
    "plantId" UUID NOT NULL,
    "nodeId" UUID NOT NULL,
    "requestedMl" DOUBLE PRECISION NOT NULL,
    "actualMl" DOUBLE PRECISION,
    "source" "IrrigationSource" NOT NULL,
    "status" "IrrigationStatus" NOT NULL DEFAULT 'PENDING',
    "startedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMPTZ(3),
    "completedAt" TIMESTAMPTZ(3),
    "errorMessage" TEXT,
    "maxDurationSeconds" INTEGER NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "ruleId" UUID,

    CONSTRAINT "IrrigationEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LightSchedule" (
    "id" UUID NOT NULL,
    "plantId" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "startTime" TEXT NOT NULL,
    "endTime" TEXT NOT NULL,
    "brightnessPercent" INTEGER NOT NULL,
    "timezone" TEXT NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "LightSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LightState" (
    "nodeId" UUID NOT NULL,
    "on" BOOLEAN NOT NULL,
    "brightnessPercent" INTEGER NOT NULL,
    "commandId" UUID,
    "confirmedAt" TIMESTAMPTZ(3),
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "LightState_pkey" PRIMARY KEY ("nodeId")
);

-- CreateTable
CREATE TABLE "AutomationRule" (
    "id" UUID NOT NULL,
    "plantId" UUID NOT NULL,
    "module" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "condition" JSONB NOT NULL,
    "action" JSONB NOT NULL,
    "cooldownSeconds" INTEGER NOT NULL,
    "lastTriggeredAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "AutomationRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditEvent" (
    "id" UUID NOT NULL,
    "timestamp" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "module" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "plantId" UUID,
    "nodeId" UUID,
    "commandId" UUID,
    "ruleId" UUID,
    "details" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "AuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'OPERATOR',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Plant_nodeId_key" ON "Plant"("nodeId");

-- CreateIndex
CREATE UNIQUE INDEX "Node_nodeKey_key" ON "Node"("nodeKey");

-- CreateIndex
CREATE UNIQUE INDEX "Device_nodeId_deviceKey_key" ON "Device"("nodeId", "deviceKey");

-- CreateIndex
CREATE INDEX "SensorReading_nodeId_measurement_timestamp_idx" ON "SensorReading"("nodeId", "measurement", "timestamp" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "SensorReading_nodeId_deviceId_measurement_timestamp_key" ON "SensorReading"("nodeId", "deviceId", "measurement", "timestamp");

-- CreateIndex
CREATE UNIQUE INDEX "IrrigationEvent_commandId_key" ON "IrrigationEvent"("commandId");

-- CreateIndex
CREATE INDEX "IrrigationEvent_nodeId_startedAt_idx" ON "IrrigationEvent"("nodeId", "startedAt" DESC);

-- CreateIndex
CREATE INDEX "IrrigationEvent_plantId_startedAt_idx" ON "IrrigationEvent"("plantId", "startedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "LightSchedule_plantId_key" ON "LightSchedule"("plantId");

-- CreateIndex
CREATE INDEX "AuditEvent_plantId_timestamp_idx" ON "AuditEvent"("plantId", "timestamp" DESC);

-- AddForeignKey
ALTER TABLE "Plant" ADD CONSTRAINT "Plant_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "Node"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Device" ADD CONSTRAINT "Device_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "Node"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SensorReading" ADD CONSTRAINT "SensorReading_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "Node"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SensorReading" ADD CONSTRAINT "SensorReading_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IrrigationEvent" ADD CONSTRAINT "IrrigationEvent_plantId_fkey" FOREIGN KEY ("plantId") REFERENCES "Plant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IrrigationEvent" ADD CONSTRAINT "IrrigationEvent_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "Node"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LightSchedule" ADD CONSTRAINT "LightSchedule_plantId_fkey" FOREIGN KEY ("plantId") REFERENCES "Plant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LightState" ADD CONSTRAINT "LightState_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "Node"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationRule" ADD CONSTRAINT "AutomationRule_plantId_fkey" FOREIGN KEY ("plantId") REFERENCES "Plant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_plantId_fkey" FOREIGN KEY ("plantId") REFERENCES "Plant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "Node"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The Compose database provides TimescaleDB. Plain PostgreSQL remains usable for
-- portable development/integration tests; all unique keys include the time key.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'timescaledb') THEN
    CREATE EXTENSION IF NOT EXISTS timescaledb;
    PERFORM create_hypertable('"SensorReading"', 'timestamp', if_not_exists => TRUE);
  ELSE
    RAISE NOTICE 'TimescaleDB is unavailable: using an ordinary indexed SensorReading table.';
  END IF;
END
$$;
