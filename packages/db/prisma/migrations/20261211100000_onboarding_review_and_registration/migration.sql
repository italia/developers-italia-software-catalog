-- Onboarding in due passaggi: i revisori di AgID approvano, poi l'ente conferma la
-- registrazione dal link ricevuto alla PEC. Il publisher si crea solo alla conferma.

-- AlterEnum: l'ente che conferma dal link, senza login
ALTER TYPE "actor_type" ADD VALUE 'ADMINISTRATION';

-- AlterTable
ALTER TABLE "onboarding_requests"
  ADD COLUMN "review_approved_at" TIMESTAMPTZ,
  ADD COLUMN "review_approved_by" TEXT,
  ADD COLUMN "registration_token_hash" TEXT,
  ADD COLUMN "registration_expires_at" TIMESTAMPTZ;

-- CreateIndex
CREATE UNIQUE INDEX "onboarding_requests_registration_token_hash_key" ON "onboarding_requests"("registration_token_hash");
