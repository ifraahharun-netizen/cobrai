-- "Delete forever": messages up to this time are erased from the inbox, and
-- retention emails up to it are hidden there (they still count in Outcomes).
ALTER TABLE "inbox_thread_states" ADD COLUMN "purgedAt" TIMESTAMP(3);
