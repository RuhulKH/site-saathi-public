-- Spec 0018: launch pre registration. A site's launch and its customers' registrations, each fee an incoming cash
-- registration_fee payment linked to its registration. Prisma's part first, then the hand written CHECKs and triggers.

-- CreateEnum
CREATE TYPE "LaunchStatus" AS ENUM ('draft', 'published', 'closed', 'cancelled');

-- CreateEnum
CREATE TYPE "RegistrationChannel" AS ENUM ('online', 'counter');

-- AlterTable
ALTER TABLE "payment" ADD COLUMN     "launch_registration_id" UUID;

-- CreateTable
CREATE TABLE "launch" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "status" "LaunchStatus" NOT NULL DEFAULT 'draft',
    "starts_at" TIMESTAMPTZ(3),
    "online_closes_at" TIMESTAMPTZ(3),
    "cash_deadline_at" TIMESTAMPTZ(3),
    "fee_per_selection_paise" BIGINT,
    "max_selections" INTEGER NOT NULL DEFAULT 5,
    "venue_name" TEXT,
    "venue_address" TEXT,
    "office_mobile" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "published_at" TIMESTAMPTZ(3),
    "published_by" TEXT,
    "cancelled_at" TIMESTAMPTZ(3),
    "cancelled_by" TEXT,
    "cancel_reason" TEXT,
    "closed_at" TIMESTAMPTZ(3),
    "closed_by" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,

    CONSTRAINT "launch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "launch_registration" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "launch_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "channel" "RegistrationChannel" NOT NULL,
    "pass_token" TEXT NOT NULL,
    "selections_allowed" INTEGER NOT NULL DEFAULT 0,
    "selections_used" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,

    CONSTRAINT "launch_registration_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "launch_tenant_id_id_key" ON "launch"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "launch_tenant_id_site_id_id_key" ON "launch"("tenant_id", "site_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "launch_site_live_key" ON "launch"("site_id") WHERE (status = ANY (ARRAY['draft'::"LaunchStatus", 'published'::"LaunchStatus"]));

-- CreateIndex
CREATE INDEX "launch_registration_site_id_customer_id_idx" ON "launch_registration"("site_id", "customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "launch_registration_tenant_id_id_key" ON "launch_registration"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "launch_registration_tenant_id_site_id_customer_id_id_key" ON "launch_registration"("tenant_id", "site_id", "customer_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "launch_registration_launch_id_customer_id_key" ON "launch_registration"("launch_id", "customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "launch_registration_launch_id_number_key" ON "launch_registration"("launch_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "launch_registration_pass_token_key" ON "launch_registration"("pass_token");

-- CreateIndex
CREATE INDEX "payment_launch_registration_idx" ON "payment"("launch_registration_id") WHERE (launch_registration_id IS NOT NULL);

-- AddForeignKey
ALTER TABLE "launch" ADD CONSTRAINT "launch_tenant_id_site_id_fkey" FOREIGN KEY ("tenant_id", "site_id") REFERENCES "site"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "launch_registration" ADD CONSTRAINT "launch_registration_tenant_id_site_id_launch_id_fkey" FOREIGN KEY ("tenant_id", "site_id", "launch_id") REFERENCES "launch"("tenant_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "launch_registration" ADD CONSTRAINT "launch_registration_tenant_id_customer_id_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customer"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment" ADD CONSTRAINT "payment_launch_registration_fk" FOREIGN KEY ("tenant_id", "site_id", "customer_id", "launch_registration_id") REFERENCES "launch_registration"("tenant_id", "site_id", "customer_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECKs (spec 0018, Data model sketch). A cancelled launch may have been a draft, so only a published or closed one
-- must carry every field publish requires.
ALTER TABLE "launch" ADD CONSTRAINT "launch_fee_whole_rupees" CHECK (
  "fee_per_selection_paise" IS NULL
  OR ("fee_per_selection_paise" % 100 = 0 AND "fee_per_selection_paise" BETWEEN 100 AND 10000000)
);
ALTER TABLE "launch" ADD CONSTRAINT "launch_max_selections_range" CHECK ("max_selections" BETWEEN 1 AND 20);
ALTER TABLE "launch" ADD CONSTRAINT "launch_office_mobile_format" CHECK (
  "office_mobile" IS NULL OR "office_mobile" ~ '^[6-9][0-9]{9}$'
);
ALTER TABLE "launch" ADD CONSTRAINT "launch_venue_length" CHECK (
  ("venue_name" IS NULL OR char_length("venue_name") BETWEEN 1 AND 120)
  AND ("venue_address" IS NULL OR char_length("venue_address") BETWEEN 1 AND 500)
);
ALTER TABLE "launch" ADD CONSTRAINT "launch_cancel_reason_length" CHECK (
  "cancel_reason" IS NULL OR char_length("cancel_reason") BETWEEN 1 AND 500
);
ALTER TABLE "launch" ADD CONSTRAINT "launch_published_complete" CHECK (
  "status" NOT IN ('published', 'closed')
  OR ("starts_at" IS NOT NULL AND "online_closes_at" IS NOT NULL AND "cash_deadline_at" IS NOT NULL
    AND "fee_per_selection_paise" IS NOT NULL AND "office_mobile" IS NOT NULL
    AND "published_at" IS NOT NULL AND "published_by" IS NOT NULL)
);
-- Each pair is checked once both are set, so a draft keeps its partial times in order too. The same India date rule
-- for the cash deadline lives in the service (modules/launches/rules.ts).
ALTER TABLE "launch" ADD CONSTRAINT "launch_times_order" CHECK (
  ("starts_at" IS NULL OR "online_closes_at" IS NULL OR "online_closes_at" <= "starts_at")
  AND ("starts_at" IS NULL OR "cash_deadline_at" IS NULL OR "cash_deadline_at" >= "starts_at" + interval '10 minutes')
);
ALTER TABLE "launch" ADD CONSTRAINT "launch_cancelled_stamped" CHECK (
  ("status" = 'cancelled' AND "cancelled_at" IS NOT NULL AND "cancelled_by" IS NOT NULL AND "cancel_reason" IS NOT NULL)
  OR ("status" <> 'cancelled' AND "cancelled_at" IS NULL AND "cancelled_by" IS NULL AND "cancel_reason" IS NULL)
);
ALTER TABLE "launch" ADD CONSTRAINT "launch_closed_stamped" CHECK (
  ("status" = 'closed' AND "closed_at" IS NOT NULL AND "closed_by" IS NOT NULL)
  OR ("status" <> 'closed' AND "closed_at" IS NULL AND "closed_by" IS NULL)
);

ALTER TABLE "launch_registration" ADD CONSTRAINT "launch_registration_selections" CHECK (
  0 <= "selections_used" AND "selections_used" <= "selections_allowed"
);
ALTER TABLE "launch_registration" ADD CONSTRAINT "launch_registration_pass_token_format" CHECK (
  "pass_token" ~ '^[A-Za-z0-9_-]{22}$'
);

-- A registration fee always names a registration (of the same site and buyer, by the foreign key above), is money
-- in, and is never for a booking or a hold; no other payment names a registration.
ALTER TABLE "payment" ADD CONSTRAINT "payment_registration_fee_shape" CHECK (
  ("launch_registration_id" IS NOT NULL) = ("purpose" = 'registration_fee')
  AND ("launch_registration_id" IS NULL
    OR ("direction" = 'incoming' AND "booking_id" IS NULL AND "hold_id" IS NULL))
);

-- A launch's status moves only draft to published, draft to cancelled, published to cancelled, and published to
-- closed.
CREATE FUNCTION "launch_flow"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (
    (OLD."status" = 'draft' AND NEW."status" IN ('published', 'cancelled'))
    OR (OLD."status" = 'published' AND NEW."status" IN ('cancelled', 'closed'))
  ) THEN
    RAISE EXCEPTION 'launch_flow: launch % cannot move from % to %', OLD."id", OLD."status", NEW."status"
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "launch_flow"
BEFORE UPDATE OF "status" ON "launch"
FOR EACH ROW
EXECUTE FUNCTION "launch_flow"();

-- The fee per selection is frozen once any fee was ever recorded on the launch, reversed or not: a reversed fee was
-- still priced on it (AC-3).
CREATE FUNCTION "launch_fee_frozen"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."fee_per_selection_paise" IS DISTINCT FROM OLD."fee_per_selection_paise" AND EXISTS (
    SELECT 1 FROM "payment" p JOIN "launch_registration" r ON r."id" = p."launch_registration_id"
    WHERE r."launch_id" = OLD."id" AND p."purpose" = 'registration_fee'
  ) THEN
    RAISE EXCEPTION 'launch_fee_frozen: launch % has fees, so its fee per selection cannot change', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "launch_fee_frozen"
BEFORE UPDATE OF "fee_per_selection_paise" ON "launch"
FOR EACH ROW
EXECUTE FUNCTION "launch_fee_frozen"();

-- A registration never moves to another launch, buyer, number, or channel, and is never deleted.
CREATE FUNCTION "launch_registration_frozen"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'launch_registration_frozen: registrations are never deleted'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW."tenant_id", NEW."site_id", NEW."launch_id", NEW."customer_id", NEW."number", NEW."channel")
     IS DISTINCT FROM
     (OLD."tenant_id", OLD."site_id", OLD."launch_id", OLD."customer_id", OLD."number", OLD."channel") THEN
    RAISE EXCEPTION 'launch_registration_frozen: registration % keeps its launch, buyer, number, and channel', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "launch_registration_frozen"
BEFORE UPDATE OR DELETE ON "launch_registration"
FOR EACH ROW
EXECUTE FUNCTION "launch_registration_frozen"();

-- At commit: a registration's selections allowed times its launch's fee per selection is exactly the sum of its live
-- fees (incoming registration_fee payments no other payment reverses). #27 must lower selections_allowed in the same
-- transaction as a reversal. The trigger argument names the column holding the registration id on the firing table.
CREATE FUNCTION "launch_registration_fees_match"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  target uuid := (to_jsonb(NEW) ->> TG_ARGV[0])::uuid;
  allowed integer;
  fee bigint;
  ledger bigint;
BEGIN
  IF target IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT r."selections_allowed", l."fee_per_selection_paise" INTO allowed, fee
  FROM "launch_registration" r JOIN "launch" l ON l."id" = r."launch_id"
  WHERE r."id" = target;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(sum(p."amount_paise"), 0) INTO ledger
  FROM "payment" p
  WHERE p."launch_registration_id" = target AND p."purpose" = 'registration_fee' AND p."direction" = 'incoming'
    AND NOT EXISTS (SELECT 1 FROM "payment" x WHERE x."reverses_payment_id" = p."id");
  IF allowed::bigint * coalesce(fee, 0) <> ledger THEN
    RAISE EXCEPTION 'launch_registration_fees_match: registration % allows % selections at % paise but its live fees add up to %', target, allowed, fee, ledger
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "launch_registration_fees_match"
AFTER INSERT OR UPDATE OF "selections_allowed" ON "launch_registration"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "launch_registration_fees_match"('id');

CREATE CONSTRAINT TRIGGER "launch_registration_fees_match"
AFTER INSERT ON "payment"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "launch_registration_fees_match"('launch_registration_id');

-- The audit trail (spec 0006). launch_registration records only the columns listed, never the pass code (AC-14); a
-- pass reissue still shows as a changed updated_at.
CREATE TRIGGER "launch_audit" AFTER INSERT OR UPDATE OR DELETE ON "launch" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "launch_stamp_actor" BEFORE INSERT OR UPDATE ON "launch" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();
CREATE TRIGGER "launch_registration_audit" AFTER INSERT OR UPDATE OR DELETE ON "launch_registration" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"(
  'id', 'tenant_id', 'site_id', 'launch_id', 'customer_id', 'number', 'channel', 'selections_allowed', 'selections_used',
  'created_at', 'updated_at', 'created_by', 'updated_by'
);
CREATE TRIGGER "launch_registration_stamp_actor" BEFORE INSERT OR UPDATE ON "launch_registration" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();

