-- When a reply sent from the inbox was first opened / clicked (from Resend).
ALTER TABLE "inbox_messages" ADD COLUMN "openedAt" TIMESTAMP(3);
ALTER TABLE "inbox_messages" ADD COLUMN "clickedAt" TIMESTAMP(3);
