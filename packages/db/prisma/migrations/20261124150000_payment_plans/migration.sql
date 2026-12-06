-- CreateEnum
CREATE TYPE "PaymentPlanType" AS ENUM ('full_payment', 'down_payment_emi', 'milestone', 'custom');

-- CreateEnum
CREATE TYPE "BookingPlanSource" AS ENUM ('site_plan', 'custom_booking');

-- CreateEnum
CREATE TYPE "BookingPlanStatus" AS ENUM ('current', 'replaced');

-- CreateEnum
CREATE TYPE "InstallmentKind" AS ENUM ('full_payment', 'down_payment', 'monthly', 'plan_row', 'custom');

-- CreateEnum
CREATE TYPE "InstallmentStatus" AS ENUM ('due', 'partially_paid', 'paid', 'waived', 'superseded');

-- CreateEnum
CREATE TYPE "AllocationKind" AS ENUM ('installment', 'fee_adjustment', 'forfeit');

-- AlterTable
ALTER TABLE "payment" ADD COLUMN     "receipt_summary" JSONB;

-- CreateTable
CREATE TABLE "payment_plan" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "type" "PaymentPlanType" NOT NULL,
    "rules" JSONB NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,
    "deleted_at" TIMESTAMPTZ(3),
    "deleted_by" TEXT,

    CONSTRAINT "payment_plan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "site_milestone" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "reached_on" DATE,
    "reached_by" TEXT,
    "change_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,
    "deleted_at" TIMESTAMPTZ(3),
    "deleted_by" TEXT,

    CONSTRAINT "site_milestone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "booking_plan" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "source" "BookingPlanSource" NOT NULL,
    "payment_plan_id" UUID,
    "plan_snapshot" JSONB NOT NULL,
    "plan_discount_paise" BIGINT NOT NULL DEFAULT 0,
    "starts_on" DATE NOT NULL,
    "reason" TEXT,
    "status" "BookingPlanStatus" NOT NULL DEFAULT 'current',
    "assigned_by" TEXT NOT NULL,
    "assigned_at" TIMESTAMPTZ(3) NOT NULL,
    "replaced_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,

    CONSTRAINT "booking_plan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "installment" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "booking_plan_id" UUID NOT NULL,
    "ended_by_plan_id" UUID,
    "seq" INTEGER NOT NULL,
    "kind" "InstallmentKind" NOT NULL,
    "label" TEXT,
    "number" INTEGER,
    "due_date" DATE,
    "milestone_id" UUID,
    "days_to_pay" INTEGER,
    "amount_paise" BIGINT NOT NULL,
    "paid_paise" BIGINT NOT NULL DEFAULT 0,
    "late_fee_paise" BIGINT NOT NULL DEFAULT 0,
    "status" "InstallmentStatus" NOT NULL DEFAULT 'due',
    "original_amount_paise" BIGINT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,

    CONSTRAINT "installment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_allocation" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "booking_id" UUID,
    "installment_id" UUID,
    "kind" "AllocationKind" NOT NULL,
    "amount_paise" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,

    CONSTRAINT "payment_allocation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_plan_tenant_id_id_key" ON "payment_plan"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_plan_tenant_id_site_id_id_key" ON "payment_plan"("tenant_id", "site_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_plan_one_default" ON "payment_plan"("site_id") WHERE (is_default AND (deleted_at IS NULL));

-- CreateIndex
CREATE UNIQUE INDEX "site_milestone_tenant_id_id_key" ON "site_milestone"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "site_milestone_tenant_id_site_id_id_key" ON "site_milestone"("tenant_id", "site_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "booking_plan_tenant_id_id_key" ON "booking_plan"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "booking_plan_tenant_id_booking_id_id_key" ON "booking_plan"("tenant_id", "booking_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "booking_plan_booking_id_seq_key" ON "booking_plan"("booking_id", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "booking_plan_one_current" ON "booking_plan"("booking_id") WHERE (status = 'current'::"BookingPlanStatus");

-- CreateIndex
CREATE INDEX "installment_dues_idx" ON "installment"("tenant_id", "site_id", "due_date", "id") WHERE (status = ANY (ARRAY['due'::"InstallmentStatus", 'partially_paid'::"InstallmentStatus"]));

-- CreateIndex
CREATE INDEX "installment_booking_id_status_idx" ON "installment"("booking_id", "status");

-- CreateIndex
CREATE INDEX "installment_milestone_live_idx" ON "installment"("milestone_id") WHERE (status <> 'superseded'::"InstallmentStatus");

-- CreateIndex
CREATE UNIQUE INDEX "installment_tenant_id_id_key" ON "installment"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "installment_tenant_id_booking_id_id_key" ON "installment"("tenant_id", "booking_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "installment_booking_id_seq_key" ON "installment"("booking_id", "seq");

-- CreateIndex
CREATE INDEX "payment_allocation_installment_id_idx" ON "payment_allocation"("installment_id");

-- CreateIndex
CREATE INDEX "payment_allocation_booking_id_idx" ON "payment_allocation"("booking_id");

-- CreateIndex
CREATE INDEX "payment_allocation_payment_id_idx" ON "payment_allocation"("payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_allocation_tenant_id_id_key" ON "payment_allocation"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_allocation_payment_installment_key" ON "payment_allocation"("payment_id", "installment_id") WHERE (installment_id IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "booking_tenant_site_id_key" ON "booking"("tenant_id", "site_id", "id");

-- AddForeignKey
ALTER TABLE "payment_plan" ADD CONSTRAINT "payment_plan_tenant_id_site_id_fkey" FOREIGN KEY ("tenant_id", "site_id") REFERENCES "site"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "site_milestone" ADD CONSTRAINT "site_milestone_tenant_id_site_id_fkey" FOREIGN KEY ("tenant_id", "site_id") REFERENCES "site"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_plan" ADD CONSTRAINT "booking_plan_tenant_id_site_id_booking_id_fkey" FOREIGN KEY ("tenant_id", "site_id", "booking_id") REFERENCES "booking"("tenant_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_plan" ADD CONSTRAINT "booking_plan_tenant_id_site_id_payment_plan_id_fkey" FOREIGN KEY ("tenant_id", "site_id", "payment_plan_id") REFERENCES "payment_plan"("tenant_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "installment" ADD CONSTRAINT "installment_tenant_id_site_id_booking_id_fkey" FOREIGN KEY ("tenant_id", "site_id", "booking_id") REFERENCES "booking"("tenant_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "installment" ADD CONSTRAINT "installment_tenant_id_booking_id_booking_plan_id_fkey" FOREIGN KEY ("tenant_id", "booking_id", "booking_plan_id") REFERENCES "booking_plan"("tenant_id", "booking_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "installment" ADD CONSTRAINT "installment_tenant_id_booking_id_ended_by_plan_id_fkey" FOREIGN KEY ("tenant_id", "booking_id", "ended_by_plan_id") REFERENCES "booking_plan"("tenant_id", "booking_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "installment" ADD CONSTRAINT "installment_tenant_id_site_id_milestone_id_fkey" FOREIGN KEY ("tenant_id", "site_id", "milestone_id") REFERENCES "site_milestone"("tenant_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_allocation" ADD CONSTRAINT "payment_allocation_tenant_id_payment_id_fkey" FOREIGN KEY ("tenant_id", "payment_id") REFERENCES "payment"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_allocation" ADD CONSTRAINT "payment_allocation_tenant_id_site_id_booking_id_fkey" FOREIGN KEY ("tenant_id", "site_id", "booking_id") REFERENCES "booking"("tenant_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_allocation" ADD CONSTRAINT "payment_allocation_tenant_id_booking_id_installment_id_fkey" FOREIGN KEY ("tenant_id", "booking_id", "installment_id") REFERENCES "installment"("tenant_id", "booking_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand written (spec 0011): Prisma's diff ignores these, so a rebuilt or squashed history must carry
-- them over. The presence test in packages/db (migration-guards.pg.test.ts) lists every name below.
-- The three constraint triggers at the end are DEFERRABLE INITIALLY DEFERRED: they check the whole
-- result at commit, so a transaction may write a booking's rows, payments, and allocations in any order.
-- ---------------------------------------------------------------------------

-- payment_plan: names are unique among a site's live plans in any case, and only a live plan is the default.
ALTER TABLE "payment_plan" ADD CONSTRAINT "payment_plan_version_positive" CHECK ("version" >= 1);
ALTER TABLE "payment_plan" ADD CONSTRAINT "payment_plan_default_live" CHECK (NOT "is_default" OR "deleted_at" IS NULL);
CREATE UNIQUE INDEX "payment_plan_name_key" ON "payment_plan" ("site_id", lower("name")) WHERE "deleted_at" IS NULL;

-- A plan's rules are shaped by its type, so the type is fixed at creation (AC-1), even by SQL. An AFTER
-- trigger: its name sorts after payment_plan_stamp_actor, which must stay the last BEFORE trigger (spec 0006,
-- AC-6), and raising here still refuses the whole statement.
CREATE FUNCTION "payment_plan_type_frozen"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."type" IS DISTINCT FROM OLD."type" THEN
    RAISE EXCEPTION 'payment_plan_type_frozen: a plan''s type never changes (plan %)', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER "payment_plan_type_frozen"
AFTER UPDATE OF "type" ON "payment_plan"
FOR EACH ROW
EXECUTE FUNCTION "payment_plan_type_frozen"();

-- site_milestone: a reached stage names who marked it; a correction or undo keeps its reason.
ALTER TABLE "site_milestone" ADD CONSTRAINT "site_milestone_reached_by" CHECK (("reached_on" IS NULL) = ("reached_by" IS NULL));
ALTER TABLE "site_milestone" ADD CONSTRAINT "site_milestone_reason_length" CHECK ("change_reason" IS NULL OR char_length("change_reason") BETWEEN 1 AND 200);
CREATE UNIQUE INDEX "site_milestone_name_key" ON "site_milestone" ("site_id", lower("name")) WHERE "deleted_at" IS NULL;

-- booking_plan: a site plan names its template and Custom for this booking does not; a replaced plan
-- carries when; only a change carries a reason.
ALTER TABLE "booking_plan" ADD CONSTRAINT "booking_plan_discount_nonnegative" CHECK ("plan_discount_paise" >= 0);
ALTER TABLE "booking_plan" ADD CONSTRAINT "booking_plan_source_matches" CHECK (("source" = 'site_plan') = ("payment_plan_id" IS NOT NULL));
ALTER TABLE "booking_plan" ADD CONSTRAINT "booking_plan_replaced_at" CHECK (("status" = 'replaced') = ("replaced_at" IS NOT NULL));
ALTER TABLE "booking_plan" ADD CONSTRAINT "booking_plan_reason" CHECK ("reason" IS NULL OR char_length("reason") BETWEEN 1 AND 200);

-- A plan given to a booking is frozen when assigned: it is never deleted, and the only change is
-- current -> replaced, with its time and the stamps. Named to sort before booking_plan_stamp_actor.
CREATE FUNCTION "booking_plan_frozen"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  moving CONSTANT text[] := ARRAY['status', 'replaced_at', 'updated_at', 'updated_by'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'booking_plan_frozen: a booking''s plan history is never deleted'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD."status" <> 'current' OR NEW."status" <> 'replaced'
    OR (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) THEN
    RAISE EXCEPTION 'booking_plan_frozen: a plan given to a booking never changes; it may only be replaced (plan %)', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "booking_plan_frozen"
BEFORE UPDATE OR DELETE ON "booking_plan"
FOR EACH ROW
EXECUTE FUNCTION "booking_plan_frozen"();

-- installment: the paid amount stays within the amount and agrees with the status; a superseded row
-- holds no money; a stage row has its days to pay; every row has a date or a stage; typed labels only on
-- plan and custom rows; a number only on monthly rows; a row closed at a plan change is paid and kept
-- its larger old amount; a superseded row names the plan that ended it.
ALTER TABLE "installment" ADD CONSTRAINT "installment_amount_positive" CHECK ("amount_paise" > 0);
ALTER TABLE "installment" ADD CONSTRAINT "installment_paid_range" CHECK ("paid_paise" BETWEEN 0 AND "amount_paise");
ALTER TABLE "installment" ADD CONSTRAINT "installment_status_matches_paid" CHECK (
  "status" IN ('waived', 'superseded')
  OR ("status" = 'due' AND "paid_paise" = 0)
  OR ("status" = 'partially_paid' AND "paid_paise" > 0 AND "paid_paise" < "amount_paise")
  OR ("status" = 'paid' AND "paid_paise" = "amount_paise")
);
ALTER TABLE "installment" ADD CONSTRAINT "installment_superseded_empty" CHECK ("status" <> 'superseded' OR "paid_paise" = 0);
ALTER TABLE "installment" ADD CONSTRAINT "installment_stage_pair" CHECK (("milestone_id" IS NULL) = ("days_to_pay" IS NULL));
ALTER TABLE "installment" ADD CONSTRAINT "installment_dated_or_staged" CHECK ("due_date" IS NOT NULL OR "milestone_id" IS NOT NULL);
ALTER TABLE "installment" ADD CONSTRAINT "installment_label_kind" CHECK (("kind" IN ('plan_row', 'custom')) = ("label" IS NOT NULL));
ALTER TABLE "installment" ADD CONSTRAINT "installment_number_kind" CHECK (("kind" = 'monthly') = ("number" IS NOT NULL));
ALTER TABLE "installment" ADD CONSTRAINT "installment_closed_shape" CHECK (
  "original_amount_paise" IS NULL
  OR ("status" = 'paid' AND "original_amount_paise" > "amount_paise" AND "ended_by_plan_id" IS NOT NULL)
);
ALTER TABLE "installment" ADD CONSTRAINT "installment_ended_shape" CHECK ("status" <> 'superseded' OR "ended_by_plan_id" IS NOT NULL);

-- An installment is never deleted, and what it is never changes: its booking, the plan that made it,
-- its number, kind, label, stage, and days to pay. Its amount changes once, only when a plan change
-- closes it at what was paid, keeping the old amount (AC-8). Named to sort before installment_stamp_actor.
CREATE FUNCTION "installment_frozen"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  frozen CONSTANT text[] := ARRAY[
    'tenant_id', 'site_id', 'booking_id', 'booking_plan_id', 'seq', 'kind', 'label', 'number', 'milestone_id',
    'days_to_pay', 'late_fee_paise'
  ];
  changed text[];
  closing boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'installment_frozen: installments are never deleted; supersede them at a plan change'
      USING ERRCODE = 'restrict_violation';
  END IF;
  SELECT array_agg(field ORDER BY field) INTO changed
  FROM unnest(frozen) AS field
  WHERE to_jsonb(NEW) -> field IS DISTINCT FROM to_jsonb(OLD) -> field;
  IF changed IS NOT NULL THEN
    RAISE EXCEPTION 'installment_frozen: these never change on an installment (tried: %)', array_to_string(changed, ', ')
      USING ERRCODE = 'restrict_violation';
  END IF;
  closing := OLD."original_amount_paise" IS NULL AND NEW."original_amount_paise" = OLD."amount_paise"
    AND NEW."amount_paise" = NEW."paid_paise";
  IF NEW."original_amount_paise" IS DISTINCT FROM OLD."original_amount_paise" AND NOT closing THEN
    RAISE EXCEPTION 'installment_frozen: the original amount is set once, when a plan change closes the row (installment %)', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."amount_paise" IS DISTINCT FROM OLD."amount_paise" AND NOT closing THEN
    RAISE EXCEPTION 'installment_frozen: an amount changes only when a plan change closes the row at what was paid (installment %)', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "installment_frozen"
BEFORE UPDATE OR DELETE ON "installment"
FOR EACH ROW
EXECUTE FUNCTION "installment_frozen"();

-- payment_allocation: amounts are positive, and the ids match the kind (spec 0003): an installment
-- allocation names its booking and row, a fee adjustment its booking, a forfeit neither.
ALTER TABLE "payment_allocation" ADD CONSTRAINT "payment_allocation_amount_positive" CHECK ("amount_paise" > 0);
ALTER TABLE "payment_allocation" ADD CONSTRAINT "payment_allocation_kind_shape" CHECK (
  ("kind" = 'installment' AND "booking_id" IS NOT NULL AND "installment_id" IS NOT NULL)
  OR ("kind" = 'fee_adjustment' AND "booking_id" IS NOT NULL AND "installment_id" IS NULL)
  OR ("kind" = 'forfeit' AND "booking_id" IS NULL AND "installment_id" IS NULL)
);

-- Allocations are ledger rows: never edited or deleted. A correction is a reversal's mirroring rows (#27).
CREATE FUNCTION "payment_allocation_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'payment_allocation_immutable: allocations are never changed or deleted (% refused)', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "payment_allocation_immutable"
BEFORE UPDATE OR DELETE ON "payment_allocation"
FOR EACH ROW
EXECUTE FUNCTION "payment_allocation_immutable"();

-- An allocation spends its payment's money on that payment's own site and booking, and a payment's
-- allocations never add up to more than its amount. The payment row is locked FOR SHARE, so it cannot
-- change while the sum is read.
CREATE FUNCTION "payment_allocation_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  paid record;
  allocated bigint;
BEGIN
  SELECT "site_id", "booking_id", "amount_paise" INTO paid FROM "payment"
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
  IF NEW."kind" = 'installment' AND paid."booking_id" IS DISTINCT FROM NEW."booking_id" THEN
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

CREATE TRIGGER "payment_allocation_guard"
BEFORE INSERT ON "payment_allocation"
FOR EACH ROW
EXECUTE FUNCTION "payment_allocation_guard"();

-- At commit: an installment's paid amount is exactly its allocations from incoming payments minus those
-- from outgoing ones (#27's reversals; none yet). The trigger argument names the column holding the
-- installment id on the table that fired it.
CREATE FUNCTION "installment_paid_matches"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  target uuid := (to_jsonb(NEW) ->> TG_ARGV[0])::uuid;
  row_paid bigint;
  ledger bigint;
BEGIN
  IF target IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT "paid_paise" INTO row_paid FROM "installment" WHERE "id" = target;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(sum(CASE p."direction" WHEN 'incoming' THEN a."amount_paise" ELSE -a."amount_paise" END), 0)
  INTO ledger
  FROM "payment_allocation" a JOIN "payment" p ON p."id" = a."payment_id"
  WHERE a."installment_id" = target;
  IF row_paid <> ledger THEN
    RAISE EXCEPTION 'installment_paid_matches: installment % holds % paise but its allocations add up to %', target, row_paid, ledger
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "installment_paid_matches"
AFTER INSERT ON "payment_allocation"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "installment_paid_matches"('installment_id');

CREATE CONSTRAINT TRIGGER "installment_paid_matches"
AFTER INSERT OR UPDATE OF "paid_paise" ON "installment"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "installment_paid_matches"('id');

-- At commit, for a booking with a current plan that is active or completed: its live rows (all but
-- superseded) add up to its total minus the plan discount; it is completed exactly when every live row is
-- paid; and every incoming payment that is not a reversal is fully allocated. Bookings from before this
-- migration have no plan and are skipped. A stage dating a row (due_date only) does not fire it.
CREATE FUNCTION "booking_schedule_consistent"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  target uuid := (to_jsonb(NEW) ->> TG_ARGV[0])::uuid;
  booked record;
  discount bigint;
  live_total bigint;
  unpaid integer;
  unallocated uuid;
BEGIN
  IF target IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT "status", "total_paise" INTO booked FROM "booking" WHERE "id" = target;
  IF NOT FOUND OR booked."status" NOT IN ('active', 'completed') THEN
    RETURN NULL;
  END IF;
  SELECT "plan_discount_paise" INTO discount FROM "booking_plan" WHERE "booking_id" = target AND "status" = 'current';
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(sum("amount_paise"), 0), count(*) FILTER (WHERE "status" <> 'paid')
  INTO live_total, unpaid
  FROM "installment" WHERE "booking_id" = target AND "status" <> 'superseded';
  IF live_total <> booked."total_paise" - discount THEN
    RAISE EXCEPTION 'booking_schedule_consistent: booking % has live rows of % paise for a payable of %', target,
      live_total, booked."total_paise" - discount
      USING ERRCODE = 'check_violation';
  END IF;
  IF (booked."status" = 'completed') <> (unpaid = 0) THEN
    RAISE EXCEPTION 'booking_schedule_consistent: booking % is % with % unpaid rows', target, booked."status", unpaid
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT p."id" INTO unallocated FROM "payment" p
  WHERE p."booking_id" = target AND p."direction" = 'incoming' AND p."reverses_payment_id" IS NULL
    AND p."amount_paise" <> (SELECT coalesce(sum(a."amount_paise"), 0) FROM "payment_allocation" a WHERE a."payment_id" = p."id")
  LIMIT 1;
  IF unallocated IS NOT NULL THEN
    RAISE EXCEPTION 'booking_schedule_consistent: payment % of booking % is not fully allocated', unallocated, target
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "booking_schedule_consistent"
AFTER INSERT OR UPDATE OF "amount_paise", "status" ON "installment"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "booking_schedule_consistent"('booking_id');

CREATE CONSTRAINT TRIGGER "booking_schedule_consistent"
AFTER INSERT OR UPDATE OF "status" ON "booking_plan"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "booking_schedule_consistent"('booking_id');

CREATE CONSTRAINT TRIGGER "booking_schedule_consistent"
AFTER UPDATE OF "status" ON "booking"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "booking_schedule_consistent"('id');

CREATE CONSTRAINT TRIGGER "booking_schedule_consistent"
AFTER INSERT ON "payment"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (NEW."booking_id" IS NOT NULL)
EXECUTE FUNCTION "booking_schedule_consistent"('booking_id');

-- Every booking from this migration on commits with a current plan (AC-16). Bookings inserted before
-- are untouched: the trigger fires only on new inserts.
CREATE FUNCTION "booking_has_plan"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "booking_plan" WHERE "booking_id" = NEW."id" AND "status" = 'current') THEN
    RAISE EXCEPTION 'booking_has_plan: booking % was committed without a current payment plan', NEW."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "booking_has_plan"
AFTER INSERT ON "booking"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "booking_has_plan"();

-- The audit trail (spec 0006) on every new table.
CREATE TRIGGER "payment_plan_audit" AFTER INSERT OR UPDATE OR DELETE ON "payment_plan" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "site_milestone_audit" AFTER INSERT OR UPDATE OR DELETE ON "site_milestone" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "booking_plan_audit" AFTER INSERT OR UPDATE OR DELETE ON "booking_plan" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "installment_audit" AFTER INSERT OR UPDATE OR DELETE ON "installment" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "payment_allocation_audit" AFTER INSERT OR UPDATE OR DELETE ON "payment_allocation" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "payment_plan_stamp_actor" BEFORE INSERT OR UPDATE ON "payment_plan" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();
CREATE TRIGGER "site_milestone_stamp_actor" BEFORE INSERT OR UPDATE ON "site_milestone" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();
CREATE TRIGGER "booking_plan_stamp_actor" BEFORE INSERT OR UPDATE ON "booking_plan" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();
CREATE TRIGGER "installment_stamp_actor" BEFORE INSERT OR UPDATE ON "installment" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();
CREATE TRIGGER "payment_allocation_stamp_actor" BEFORE INSERT OR UPDATE ON "payment_allocation" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();

