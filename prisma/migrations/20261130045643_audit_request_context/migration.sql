-- AlterTable
ALTER TABLE "audit_events" ADD COLUMN     "ip" TEXT,
ADD COLUMN     "requestId" UUID,
ADD COLUMN     "userAgent" VARCHAR(512);
