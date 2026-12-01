-- CreateEnum
CREATE TYPE "ClientType" AS ENUM ('confidential', 'public');

-- AlterTable
ALTER TABLE "applications" ADD COLUMN     "allowedScopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "clientType" "ClientType" NOT NULL DEFAULT 'confidential',
ALTER COLUMN "clientSecretHash" DROP NOT NULL,
ALTER COLUMN "secretIssuedAt" DROP NOT NULL;
