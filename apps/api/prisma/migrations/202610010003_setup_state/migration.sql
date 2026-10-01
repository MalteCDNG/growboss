-- Add only the persistent onboarding marker; existing installation data stays intact.
CREATE TABLE "SetupState" (
    "id" TEXT NOT NULL,
    "completedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SetupState_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SetupState_single_installation" CHECK ("id" = 'installation')
);
