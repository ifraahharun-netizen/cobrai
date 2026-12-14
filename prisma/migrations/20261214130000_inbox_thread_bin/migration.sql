-- Conversations moved to the Bin (restorable); a newer message brings one back.
ALTER TABLE "inbox_thread_states" ADD COLUMN "deletedAt" TIMESTAMP(3);
