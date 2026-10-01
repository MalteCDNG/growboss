-- Tombstones retain node identities and history after credentials are revoked.
ALTER TABLE "Node" ADD COLUMN "archivedAt" TIMESTAMPTZ(3);
CREATE INDEX "Node_archivedAt_nodeKey_idx" ON "Node"("archivedAt", "nodeKey");
