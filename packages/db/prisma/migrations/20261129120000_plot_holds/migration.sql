-- AlterTable
ALTER TABLE "payment" ADD COLUMN     "hold_id" UUID,
ADD COLUMN     "refunds_payment_id" UUID;

-- AlterTable
ALTER TABLE "site" ADD COLUMN     "broker_hold_cap" INTEGER NOT NULL DEFAULT 5,
ADD COLUMN     "hold_minutes" INTEGER NOT NULL DEFAULT 120,
ADD COLUMN     "token_hold_minutes" INTEGER NOT NULL DEFAULT 2880,
ADD COLUMN     "token_paise" BIGINT;

-- CreateTable
CREATE TABLE "hold_extension" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "hold_id" UUID NOT NULL,
    "from_expires_at" TIMESTAMPTZ(3) NOT NULL,
    "to_expires_at" TIMESTAMPTZ(3) NOT NULL,
    "note" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,

    CONSTRAINT "hold_extension_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "hold_extension_hold_id_created_at_idx" ON "hold_extension"("hold_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "hold_extension_tenant_id_id_key" ON "hold_extension"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "hold_active_expiry_idx" ON "hold"("expires_at") WHERE (status = 'active'::"HoldStatus");

-- CreateIndex
CREATE INDEX "hold_active_broker_idx" ON "hold"("site_id", "broker_id") WHERE (status = 'active'::"HoldStatus" AND broker_id IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "hold_tenant_site_id_key" ON "hold"("tenant_id", "site_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "hold_tenant_site_customer_id_key" ON "hold"("tenant_id", "site_id", "customer_id", "id");

-- CreateIndex
CREATE INDEX "payment_site_token_idx" ON "payment"("site_id", "customer_id") WHERE (purpose = 'token'::"PaymentPurpose");

-- CreateIndex
CREATE UNIQUE INDEX "payment_hold_token_key" ON "payment"("hold_id") WHERE (hold_id IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "payment_refunds_payment_key" ON "payment"("refunds_payment_id") WHERE (refunds_payment_id IS NOT NULL);

-- AddForeignKey
ALTER TABLE "hold_extension" ADD CONSTRAINT "hold_extension_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hold_extension" ADD CONSTRAINT "hold_extension_tenant_id_site_id_fkey" FOREIGN KEY ("tenant_id", "site_id") REFERENCES "site"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hold_extension" ADD CONSTRAINT "hold_extension_tenant_id_site_id_hold_id_fkey" FOREIGN KEY ("tenant_id", "site_id", "hold_id") REFERENCES "hold"("tenant_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment" ADD CONSTRAINT "payment_hold_fk" FOREIGN KEY ("tenant_id", "site_id", "customer_id", "hold_id") REFERENCES "hold"("tenant_id", "site_id", "customer_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment" ADD CONSTRAINT "payment_refunds_payment_fk" FOREIGN KEY ("tenant_id", "refunds_payment_id") REFERENCES "payment"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Hand written (spec 0016): Prisma's diff ignores these, so a rebuilt or squashed history must carry
-- them over. The presence test in packages/db (migration-guards.pg.test.ts) lists every name below.
-- ---------------------------------------------------------------------------

-- A site's hold rules (AC-11): the lengths in minutes, the token as whole rupees in paise or none, and the broker cap.
ALTER TABLE "site" ADD CONSTRAINT "site_hold_minutes_range" CHECK ("hold_minutes" BETWEEN 5 AND 4320);
ALTER TABLE "site" ADD CONSTRAINT "site_token_hold_minutes_range" CHECK ("token_hold_minutes" BETWEEN 30 AND 43200);
ALTER TABLE "site" ADD CONSTRAINT "site_token_hold_not_shorter" CHECK ("token_hold_minutes" >= "hold_minutes");
ALTER TABLE "site" ADD CONSTRAINT "site_token_amount" CHECK (
  "token_paise" IS NULL OR ("token_paise" % 100 = 0 AND "token_paise" BETWEEN 100 AND 1000000000000)
);
ALTER TABLE "site" ADD CONSTRAINT "site_broker_hold_cap_range" CHECK ("broker_hold_cap" BETWEEN 1 AND 100);

-- Only an incoming token that reverses nothing names a hold, and only an outgoing refund names what it pays back.
ALTER TABLE "payment" ADD CONSTRAINT "payment_hold_is_token" CHECK (
  "hold_id" IS NULL OR ("purpose" = 'token' AND "direction" = 'incoming' AND "reverses_payment_id" IS NULL)
);
ALTER TABLE "payment" ADD CONSTRAINT "payment_refund_target_shape" CHECK (
  "refunds_payment_id" IS NULL OR ("purpose" = 'refund' AND "direction" = 'outgoing')
);

-- A refund pays back an incoming payment of its own tenant, site, and buyer that is not a reversal, and never more
-- than that payment's amount (AC-9). Payments never change (payment_immutable), so the target needs no lock.
CREATE FUNCTION "payment_refund_target"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  target record;
BEGIN
  SELECT "site_id", "customer_id", "direction", "reverses_payment_id", "amount_paise" INTO target FROM "payment"
  WHERE "tenant_id" = NEW."tenant_id" AND "id" = NEW."refunds_payment_id";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment_refund_target: payment % is not in this tenant', NEW."refunds_payment_id"
      USING ERRCODE = 'check_violation';
  END IF;
  IF target."direction" <> 'incoming' OR target."reverses_payment_id" IS NOT NULL
    OR target."site_id" IS DISTINCT FROM NEW."site_id" OR target."customer_id" IS DISTINCT FROM NEW."customer_id" THEN
    RAISE EXCEPTION 'payment_refund_target: a refund pays back an incoming payment of its own site and buyer, not payment %', NEW."refunds_payment_id"
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."amount_paise" > target."amount_paise" THEN
    RAISE EXCEPTION 'payment_refund_target: a refund of % paise is larger than payment % (% paise)', NEW."amount_paise",
      NEW."refunds_payment_id", target."amount_paise"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "payment_refund_target"
BEFORE INSERT ON "payment"
FOR EACH ROW
WHEN (NEW."refunds_payment_id" IS NOT NULL)
EXECUTE FUNCTION "payment_refund_target"();

-- A payment that has a refund has no allocations, and one with allocations is never refunded: a token is applied or
-- refunded, never both. Checked at commit from either side, so the order of the writes does not matter.
CREATE FUNCTION "payment_refund_unallocated"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  paid uuid;
BEGIN
  IF TG_TABLE_NAME = 'payment' THEN
    paid := NEW."refunds_payment_id";
  ELSE
    paid := NEW."payment_id";
  END IF;
  IF EXISTS (SELECT 1 FROM "payment" WHERE "refunds_payment_id" = paid)
    AND EXISTS (SELECT 1 FROM "payment_allocation" WHERE "payment_id" = paid) THEN
    RAISE EXCEPTION 'payment_refund_unallocated: payment % is both refunded and allocated', paid
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "payment_refund_unallocated"
AFTER INSERT ON "payment"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (NEW."refunds_payment_id" IS NOT NULL)
EXECUTE FUNCTION "payment_refund_unallocated"();

CREATE CONSTRAINT TRIGGER "payment_allocation_unrefunded"
AFTER INSERT ON "payment_allocation"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "payment_refund_unallocated"();

-- Spec 0011's guard, widened for tokens (AC-10): a token has no booking of its own (payment_immutable keeps it so), so
-- an installment allocation of a token is accepted for a booking of the token's own buyer on its own site. The site
-- check and the sum check stay; the sum check also keeps a token from being applied twice.
CREATE OR REPLACE FUNCTION "payment_allocation_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  paid record;
  allocated bigint;
BEGIN
  SELECT "site_id", "booking_id", "customer_id", "purpose", "hold_id", "amount_paise" INTO paid FROM "payment"
  WHERE "tenant_id" = NEW."tenant_id" AND "id" = NEW."payment_id"
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment_allocation_guard: payment % is not in this tenant', NEW."payment_id"
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF paid."site_id" IS DISTINCT FROM NEW."site_id" THEN
    RAISE EXCEPTION 'payment_allocation_guard: payment % was received on another site', NEW."payment_id"
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."kind" = 'installment' AND paid."booking_id" IS DISTINCT FROM NEW."booking_id" AND NOT (
    paid."booking_id" IS NULL AND paid."purpose" = 'token' AND paid."hold_id" IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM "booking"
      WHERE "tenant_id" = NEW."tenant_id" AND "id" = NEW."booking_id" AND "site_id" = paid."site_id"
        AND "customer_id" = paid."customer_id"
    )
  ) THEN
    RAISE EXCEPTION 'payment_allocation_guard: payment % was received for another booking', NEW."payment_id"
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum("amount_paise"), 0) INTO allocated FROM "payment_allocation" WHERE "payment_id" = NEW."payment_id";
  IF allocated + NEW."amount_paise" > paid."amount_paise" THEN
    RAISE EXCEPTION 'payment_allocation_guard: payment % would be allocated % paise of its %', NEW."payment_id",
      allocated + NEW."amount_paise", paid."amount_paise"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- An admin's extension (AC-6): later than before, with a note. A ledger row: never updated or deleted.
ALTER TABLE "hold_extension" ADD CONSTRAINT "hold_extension_later" CHECK ("to_expires_at" > "from_expires_at");
ALTER TABLE "hold_extension" ADD CONSTRAINT "hold_extension_note" CHECK (
  btrim("note") <> '' AND char_length("note") <= 500
);

CREATE FUNCTION "hold_extension_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'hold_extension_immutable: hold extensions are never changed or deleted (% refused)', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "hold_extension_immutable"
BEFORE UPDATE OR DELETE ON "hold_extension"
FOR EACH ROW
EXECUTE FUNCTION "hold_extension_immutable"();

-- The audit trail (spec 0006) on the new table.
CREATE TRIGGER "hold_extension_audit" AFTER INSERT OR UPDATE OR DELETE ON "hold_extension" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "hold_extension_stamp_actor" BEFORE INSERT OR UPDATE ON "hold_extension" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();

-- Every active hold from before this migration gets a deadline of now plus its site's hold length, then expires
-- normally (AC-14); the minute sweep arms its job as the deadline nears. Ended holds keep null.
UPDATE "hold" AS h SET "expires_at" = now() + make_interval(mins => s."hold_minutes")
FROM "site" AS s
WHERE s."id" = h."site_id" AND h."status" = 'active' AND h."expires_at" IS NULL;

-- Every active hold has a deadline from now on. Rolling the app back to code from before spec 0016 (which inserts
-- holds with none) needs: ALTER TABLE "hold" DROP CONSTRAINT "hold_active_has_expiry";
ALTER TABLE "hold" ADD CONSTRAINT "hold_active_has_expiry" CHECK ("status" <> 'active' OR "expires_at" IS NOT NULL);

