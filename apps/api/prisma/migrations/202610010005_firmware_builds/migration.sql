CREATE TYPE "FirmwareBuildStatus" AS ENUM ('QUEUED', 'BUILDING', 'READY', 'FAILED');
ALTER TABLE "Node" ADD COLUMN "board" TEXT, ADD COLUMN "hardware" JSONB;
CREATE TABLE "FirmwareBuild" (
  "id" UUID NOT NULL,
  "requestId" UUID NOT NULL,
  "nodeId" UUID NOT NULL,
  "board" TEXT NOT NULL CHECK ("board" IN ('esp32', 'esp32c3', 'esp32s3')),
  "requestKind" TEXT NOT NULL CHECK ("requestKind" IN ('PROVISION', 'REBUILD')),
  "status" "FirmwareBuildStatus" NOT NULL DEFAULT 'QUEUED',
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMPTZ(3),
  "errorMessage" TEXT,
  CONSTRAINT "FirmwareBuild_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "FirmwareBuild_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "Node"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "FirmwareBuild_requestId_key" ON "FirmwareBuild"("requestId");
CREATE INDEX "FirmwareBuild_nodeId_createdAt_idx" ON "FirmwareBuild"("nodeId", "createdAt" DESC);
CREATE INDEX "FirmwareBuild_status_createdAt_idx" ON "FirmwareBuild"("status", "createdAt");
