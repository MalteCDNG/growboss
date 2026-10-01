-- Preserve irrigation/audit records while freeing the physical node assignment.
ALTER TABLE "Plant" ADD COLUMN "archivedAt" TIMESTAMPTZ(3);
