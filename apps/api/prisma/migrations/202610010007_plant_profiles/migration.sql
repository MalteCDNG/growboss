CREATE TABLE "PlantProfile" (
  "key" TEXT NOT NULL,
  "definition" JSONB NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PlantProfile_pkey" PRIMARY KEY ("key")
);
