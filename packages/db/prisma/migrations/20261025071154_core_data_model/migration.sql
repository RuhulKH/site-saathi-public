-- CreateEnum
CREATE TYPE "BookingStatus" AS ENUM ('pending_approval', 'active', 'completed', 'cancelled', 'transferred');

-- CreateEnum
CREATE TYPE "PaymentDirection" AS ENUM ('incoming', 'outgoing');

-- CreateEnum
CREATE TYPE "PaymentPurpose" AS ENUM ('registration_fee', 'token', 'booking_amount', 'installment', 'transfer_fee', 'late_fee', 'refund', 'other');

-- CreateEnum
CREATE TYPE "PaymentMode" AS ENUM ('cash');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('cleared', 'pending', 'bounced');

-- CreateEnum
CREATE TYPE "SiteStatus" AS ENUM ('draft', 'pre_launch', 'launched', 'sold_out', 'closed');

-- CreateEnum
CREATE TYPE "SiteRole" AS ENUM ('site_staff', 'broker', 'land_owner', 'customer');

-- CreateEnum
CREATE TYPE "PlotStatus" AS ENUM ('available', 'held', 'booked', 'reserved', 'owner_share', 'not_for_sale', 'blocked');

-- CreateEnum
CREATE TYPE "Facing" AS ENUM ('n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw');

-- CreateEnum
CREATE TYPE "ReservedReason" AS ENUM ('vip', 'future_price_hike', 'legal', 'other');

-- CreateEnum
CREATE TYPE "TenantStatus" AS ENUM ('active', 'suspended');

-- CreateEnum
CREATE TYPE "TenantRole" AS ENUM ('builder_admin', 'accountant');

-- AlterTable
ALTER TABLE "stored_file" ADD COLUMN     "site_id" UUID,
ADD COLUMN     "tenant_id" UUID;

-- AlterTable
ALTER TABLE "user" ADD COLUMN     "is_super_admin" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "booking" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "plot_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "status" "BookingStatus" NOT NULL DEFAULT 'active',
    "total_paise" BIGINT NOT NULL,
    "list_price_paise" BIGINT,
    "discount_paise" BIGINT NOT NULL DEFAULT 0,
    "price_snapshot" JSONB,
    "broker_id" TEXT,
    "booked_by" TEXT NOT NULL,
    "booked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "agreement_signed_at" TIMESTAMPTZ(3),
    "no_dues_issued_at" TIMESTAMPTZ(3),
    "cancelled_at" TIMESTAMPTZ(3),
    "previous_booking_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,

    CONSTRAINT "booking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "mobile" TEXT NOT NULL,
    "email" TEXT,
    "address" TEXT,
    "user_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,
    "deleted_at" TIMESTAMPTZ(3),
    "deleted_by" TEXT,

    CONSTRAINT "customer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "booking_id" UUID,
    "direction" "PaymentDirection" NOT NULL,
    "purpose" "PaymentPurpose" NOT NULL,
    "mode" "PaymentMode" NOT NULL DEFAULT 'cash',
    "status" "PaymentStatus" NOT NULL DEFAULT 'cleared',
    "amount_paise" BIGINT NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "received_by" TEXT NOT NULL,
    "receipt_number" TEXT,
    "client_ref" UUID NOT NULL,
    "note" TEXT,
    "reverses_payment_id" UUID,
    "reversal_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,

    CONSTRAINT "payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "site" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "address" TEXT,
    "lat" DECIMAL(9,6),
    "lng" DECIMAL(9,6),
    "total_area_sqft" DECIMAL(14,2),
    "survey_numbers" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "rera_number" TEXT,
    "approvals" JSONB NOT NULL DEFAULT '{}',
    "status" "SiteStatus" NOT NULL DEFAULT 'draft',
    "booking_approval_required" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,
    "deleted_at" TIMESTAMPTZ(3),
    "deleted_by" TEXT,

    CONSTRAINT "site_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "site_member" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "user_id" TEXT NOT NULL,
    "role" "SiteRole" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,
    "deleted_at" TIMESTAMPTZ(3),
    "deleted_by" TEXT,

    CONSTRAINT "site_member_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plot" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "width_ft" DECIMAL(8,2),
    "depth_ft" DECIMAL(8,2),
    "area_sqft" DECIMAL(12,2) NOT NULL,
    "facing" "Facing",
    "is_corner" BOOLEAN NOT NULL DEFAULT false,
    "road_width_m" DECIMAL(5,2),
    "garden_facing" BOOLEAN NOT NULL DEFAULT false,
    "main_road" BOOLEAN NOT NULL DEFAULT false,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "PlotStatus" NOT NULL DEFAULT 'available',
    "status_version" INTEGER NOT NULL DEFAULT 0,
    "status_changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reserved_reason" "ReservedReason",
    "reserved_note" TEXT,
    "blocked_reason" TEXT,
    "status_before_block" "PlotStatus",
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,
    "deleted_at" TIMESTAMPTZ(3),
    "deleted_by" TEXT,

    CONSTRAINT "plot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "name" TEXT NOT NULL,
    "gstin" TEXT,
    "status" "TenantStatus" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,

    CONSTRAINT "tenant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_member" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "user_id" TEXT NOT NULL,
    "role" "TenantRole" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,
    "deleted_at" TIMESTAMPTZ(3),
    "deleted_by" TEXT,

    CONSTRAINT "tenant_member_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "number_sequence" (
    "tenant_id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "next_value" BIGINT NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "number_sequence_pkey" PRIMARY KEY ("tenant_id","scope")
);

-- CreateIndex
CREATE INDEX "booking_tenant_id_site_id_booked_at_idx" ON "booking"("tenant_id", "site_id", "booked_at");

-- CreateIndex
CREATE INDEX "booking_customer_id_idx" ON "booking"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "booking_tenant_id_id_key" ON "booking"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "booking_tenant_id_site_id_customer_id_id_key" ON "booking"("tenant_id", "site_id", "customer_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "booking_tenant_id_number_key" ON "booking"("tenant_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "booking_live_plot_key" ON "booking"("plot_id") WHERE (status = ANY (ARRAY['pending_approval'::"BookingStatus", 'active'::"BookingStatus", 'completed'::"BookingStatus"]));

-- CreateIndex
CREATE UNIQUE INDEX "customer_tenant_id_id_key" ON "customer"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_tenant_id_mobile_key" ON "customer"("tenant_id", "mobile") WHERE (deleted_at IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "customer_tenant_id_user_id_key" ON "customer"("tenant_id", "user_id") WHERE ((user_id IS NOT NULL) AND (deleted_at IS NULL));

-- CreateIndex
CREATE UNIQUE INDEX "payment_reverses_payment_id_key" ON "payment"("reverses_payment_id");

-- CreateIndex
CREATE INDEX "payment_tenant_id_site_id_received_at_idx" ON "payment"("tenant_id", "site_id", "received_at");

-- CreateIndex
CREATE INDEX "payment_received_by_received_at_idx" ON "payment"("received_by", "received_at");

-- CreateIndex
CREATE INDEX "payment_booking_id_idx" ON "payment"("booking_id");

-- CreateIndex
CREATE INDEX "payment_customer_id_idx" ON "payment"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_tenant_id_id_key" ON "payment"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_tenant_id_client_ref_key" ON "payment"("tenant_id", "client_ref");

-- CreateIndex
CREATE UNIQUE INDEX "payment_tenant_id_receipt_number_key" ON "payment"("tenant_id", "receipt_number") WHERE (receipt_number IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "site_tenant_id_id_key" ON "site"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "site_slug_key" ON "site"("slug") WHERE (deleted_at IS NULL);

-- CreateIndex
CREATE INDEX "site_member_user_id_idx" ON "site_member"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "site_member_tenant_id_id_key" ON "site_member"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "site_member_site_id_user_id_role_key" ON "site_member"("site_id", "user_id", "role") WHERE (deleted_at IS NULL);

-- CreateIndex
CREATE INDEX "plot_tenant_id_site_id_status_idx" ON "plot"("tenant_id", "site_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "plot_tenant_id_id_key" ON "plot"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "plot_tenant_id_site_id_id_key" ON "plot"("tenant_id", "site_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "plot_site_id_number_key" ON "plot"("site_id", "number") WHERE (deleted_at IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "tenant_name_key" ON "tenant"("name");

-- CreateIndex
CREATE INDEX "tenant_member_user_id_idx" ON "tenant_member"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_member_tenant_id_id_key" ON "tenant_member"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_member_tenant_id_user_id_role_key" ON "tenant_member"("tenant_id", "user_id", "role") WHERE (deleted_at IS NULL);

-- AddForeignKey
ALTER TABLE "booking" ADD CONSTRAINT "booking_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking" ADD CONSTRAINT "booking_tenant_id_site_id_plot_id_fkey" FOREIGN KEY ("tenant_id", "site_id", "plot_id") REFERENCES "plot"("tenant_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking" ADD CONSTRAINT "booking_tenant_id_customer_id_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customer"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking" ADD CONSTRAINT "booking_broker_id_fkey" FOREIGN KEY ("broker_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking" ADD CONSTRAINT "booking_tenant_id_previous_booking_id_fkey" FOREIGN KEY ("tenant_id", "previous_booking_id") REFERENCES "booking"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer" ADD CONSTRAINT "customer_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer" ADD CONSTRAINT "customer_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stored_file" ADD CONSTRAINT "stored_file_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stored_file" ADD CONSTRAINT "stored_file_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "site"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment" ADD CONSTRAINT "payment_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment" ADD CONSTRAINT "payment_tenant_id_site_id_fkey" FOREIGN KEY ("tenant_id", "site_id") REFERENCES "site"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment" ADD CONSTRAINT "payment_tenant_id_customer_id_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customer"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment" ADD CONSTRAINT "payment_tenant_id_site_id_customer_id_booking_id_fkey" FOREIGN KEY ("tenant_id", "site_id", "customer_id", "booking_id") REFERENCES "booking"("tenant_id", "site_id", "customer_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment" ADD CONSTRAINT "payment_tenant_id_reverses_payment_id_fkey" FOREIGN KEY ("tenant_id", "reverses_payment_id") REFERENCES "payment"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "site" ADD CONSTRAINT "site_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "site_member" ADD CONSTRAINT "site_member_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "site_member" ADD CONSTRAINT "site_member_tenant_id_site_id_fkey" FOREIGN KEY ("tenant_id", "site_id") REFERENCES "site"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "site_member" ADD CONSTRAINT "site_member_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plot" ADD CONSTRAINT "plot_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plot" ADD CONSTRAINT "plot_tenant_id_site_id_fkey" FOREIGN KEY ("tenant_id", "site_id") REFERENCES "site"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_member" ADD CONSTRAINT "tenant_member_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_member" ADD CONSTRAINT "tenant_member_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "number_sequence" ADD CONSTRAINT "number_sequence_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand written (spec 0003): CHECK constraints and triggers Prisma cannot express.
-- Prisma's diff ignores them, so a rebuilt or squashed history must carry them over.
-- The presence test in packages/db reads pg_constraint and pg_trigger for every name below.
-- ---------------------------------------------------------------------------

-- tenant
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_name_not_blank" CHECK (btrim("name") <> '');

-- plot
ALTER TABLE "plot" ADD CONSTRAINT "plot_area_positive" CHECK ("area_sqft" > 0);
ALTER TABLE "plot" ADD CONSTRAINT "plot_width_positive" CHECK ("width_ft" IS NULL OR "width_ft" > 0);
ALTER TABLE "plot" ADD CONSTRAINT "plot_depth_positive" CHECK ("depth_ft" IS NULL OR "depth_ft" > 0);
ALTER TABLE "plot" ADD CONSTRAINT "plot_road_width_positive" CHECK ("road_width_m" IS NULL OR "road_width_m" > 0);
ALTER TABLE "plot" ADD CONSTRAINT "plot_reserved_has_reason" CHECK ("status" <> 'reserved' OR "reserved_reason" IS NOT NULL);
ALTER TABLE "plot" ADD CONSTRAINT "plot_blocked_has_reason" CHECK ("status" <> 'blocked' OR ("blocked_reason" IS NOT NULL AND "status_before_block" IS NOT NULL));
ALTER TABLE "plot" ADD CONSTRAINT "plot_status_before_block_not_blocked" CHECK ("status_before_block" IS NULL OR "status_before_block" <> 'blocked');

-- customer: text plus a named CHECK, so other countries later means relaxing this, not retyping the column
ALTER TABLE "customer" ADD CONSTRAINT "customer_mobile_india" CHECK ("mobile" ~ '^[6-9][0-9]{9}$');

-- booking
ALTER TABLE "booking" ADD CONSTRAINT "booking_total_positive" CHECK ("total_paise" > 0);
ALTER TABLE "booking" ADD CONSTRAINT "booking_discount_not_negative" CHECK ("discount_paise" >= 0);
ALTER TABLE "booking" ADD CONSTRAINT "booking_total_matches_list_price" CHECK ("list_price_paise" IS NULL OR "total_paise" = "list_price_paise" - "discount_paise");

-- payment
ALTER TABLE "payment" ADD CONSTRAINT "payment_amount_positive" CHECK ("amount_paise" > 0);
ALTER TABLE "payment" ADD CONSTRAINT "payment_reversal_has_reason" CHECK (("reverses_payment_id" IS NULL) = ("reversal_reason" IS NULL));
ALTER TABLE "payment" ADD CONSTRAINT "payment_receipt_required" CHECK ("reverses_payment_id" IS NOT NULL OR "receipt_number" IS NOT NULL);
ALTER TABLE "payment" ADD CONSTRAINT "payment_refund_outgoing" CHECK ("purpose" <> 'refund' OR "direction" = 'outgoing' OR "reverses_payment_id" IS NOT NULL);

-- number_sequence
ALTER TABLE "number_sequence" ADD CONSTRAINT "number_sequence_next_value_positive" CHECK ("next_value" >= 1);

-- A reversal voids its original: same site, customer, booking, purpose, mode, and amount, the
-- opposite direction. Never a cash movement (cash handed back is a separate refund row), and never
-- itself reversed. At most one per original (unique reverses_payment_id).
CREATE FUNCTION "payment_reversal_matches"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  original "payment"%ROWTYPE;
BEGIN
  SELECT * INTO original FROM "payment"
  WHERE "tenant_id" = NEW."tenant_id" AND "id" = NEW."reverses_payment_id";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment_reversal_matches: payment % is not in this tenant', NEW."reverses_payment_id"
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF original."reverses_payment_id" IS NOT NULL THEN
    RAISE EXCEPTION 'payment_reversal_matches: a reversal cannot be reversed'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."site_id" IS DISTINCT FROM original."site_id"
    OR NEW."customer_id" IS DISTINCT FROM original."customer_id"
    OR NEW."booking_id" IS DISTINCT FROM original."booking_id"
    OR NEW."purpose" IS DISTINCT FROM original."purpose"
    OR NEW."mode" IS DISTINCT FROM original."mode"
    OR NEW."amount_paise" IS DISTINCT FROM original."amount_paise"
    OR NEW."direction" = original."direction" THEN
    RAISE EXCEPTION 'payment_reversal_matches: a reversal must copy the site, customer, booking, purpose, mode, and amount of payment %, with the opposite direction', original."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "payment_reversal_matches"
BEFORE INSERT ON "payment"
FOR EACH ROW
WHEN (NEW."reverses_payment_id" IS NOT NULL)
EXECUTE FUNCTION "payment_reversal_matches"();

-- The ledger is never deleted or edited: only status (future cheques), updated_at, and updated_by
-- may change. Compares whole rows, so columns added later are covered too. #5 builds the audit trail on top.
CREATE FUNCTION "payment_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payment_immutable: payments are never deleted; record a reversal instead'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'updated_at', 'updated_by'])
    IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'updated_at', 'updated_by']) THEN
    RAISE EXCEPTION 'payment_immutable: only status, updated_at, and updated_by of a payment can change'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "payment_immutable"
BEFORE UPDATE OR DELETE ON "payment"
FOR EACH ROW
EXECUTE FUNCTION "payment_immutable"();
