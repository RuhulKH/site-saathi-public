-- Hand edited (spec 0005): run as the owner, so the new table falls under spec 0006's default
-- privileges (the app login gets SELECT, INSERT, UPDATE on it) and its triggers call the owner's
-- audit functions.
DO $$
BEGIN
  IF current_user <> 'site_saathi_owner' THEN
    RAISE EXCEPTION 'plot_booking_loop: migrations run as site_saathi_owner (MIGRATE_DATABASE_URL), not %.', current_user;
  END IF;
END;
$$;

-- CreateEnum
CREATE TYPE "HoldKind" AS ENUM ('manual', 'launch_selection');

-- CreateEnum
CREATE TYPE "HoldStatus" AS ENUM ('active', 'converted', 'released', 'expired');

-- CreateEnum
CREATE TYPE "HoldReleaseReason" AS ENUM ('buyer_changed_mind', 'no_cash', 'entered_by_mistake', 'other', 'released_by_customer');

-- AlterTable: nullable first; the backfill below fills it, then it becomes NOT NULL.
ALTER TABLE "site" ADD COLUMN     "code" TEXT;

-- CreateTable
CREATE TABLE "hold" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "plot_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "kind" "HoldKind" NOT NULL DEFAULT 'manual',
    "held_by" TEXT NOT NULL,
    "broker_id" TEXT,
    "token_paise" BIGINT NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(3),
    "status" "HoldStatus" NOT NULL DEFAULT 'active',
    "ended_at" TIMESTAMPTZ(3),
    "ended_by" TEXT,
    "release_reason" "HoldReleaseReason",
    "release_note" TEXT,
    "booking_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,

    CONSTRAINT "hold_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "hold_tenant_id_site_id_status_created_at_idx" ON "hold"("tenant_id", "site_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "hold_customer_id_status_idx" ON "hold"("customer_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "hold_tenant_id_id_key" ON "hold"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "hold_tenant_id_booking_id_key" ON "hold"("tenant_id", "booking_id");

-- CreateIndex
CREATE UNIQUE INDEX "hold_active_plot_key" ON "hold"("plot_id") WHERE (status = 'active'::"HoldStatus");

-- AddForeignKey
ALTER TABLE "hold" ADD CONSTRAINT "hold_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hold" ADD CONSTRAINT "hold_tenant_id_site_id_fkey" FOREIGN KEY ("tenant_id", "site_id") REFERENCES "site"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hold" ADD CONSTRAINT "hold_tenant_id_site_id_plot_id_fkey" FOREIGN KEY ("tenant_id", "site_id", "plot_id") REFERENCES "plot"("tenant_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hold" ADD CONSTRAINT "hold_tenant_id_customer_id_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customer"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hold" ADD CONSTRAINT "hold_broker_id_fkey" FOREIGN KEY ("broker_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hold" ADD CONSTRAINT "hold_tenant_id_booking_id_fkey" FOREIGN KEY ("tenant_id", "booking_id") REFERENCES "booking"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand written (spec 0005): the site code backfill, CHECKs, and triggers Prisma cannot express.
-- Prisma's diff ignores them, so a rebuilt or squashed history must carry them over. The presence
-- test in packages/db (migration-guards.pg.test.ts) lists every name below.
-- ---------------------------------------------------------------------------

-- site.code for existing sites, per site in created_at order within each tenant: the first ASCII
-- letter or digit of each slug part, uppercased (aladdin-park -> AP); SITE when that gives nothing;
-- padded with X to 2 characters and cut to 6. A code already taken in the tenant is cut to 5 and
-- gets 2, then 3, and so on (cut further as the counter grows, never past 6 characters).
DO $$
DECLARE
  s record;
  base text;
  candidate text;
  n integer;
BEGIN
  FOR s IN SELECT "id", "tenant_id", "slug" FROM "site" ORDER BY "tenant_id", "created_at", "id" LOOP
    SELECT upper(string_agg(substring(part FROM '[A-Za-z0-9]'), '' ORDER BY ord))
    INTO base
    FROM unnest(string_to_array(s."slug", '-')) WITH ORDINALITY AS p(part, ord);
    base := COALESCE(NULLIF(base, ''), 'SITE');
    IF length(base) < 2 THEN
      base := rpad(base, 2, 'X');
    END IF;
    base := left(base, 6);
    candidate := base;
    n := 1;
    WHILE EXISTS (SELECT 1 FROM "site" WHERE "tenant_id" = s."tenant_id" AND "code" = candidate) LOOP
      n := n + 1;
      candidate := left(base, 6 - length(n::text)) || n::text;
    END LOOP;
    UPDATE "site" SET "code" = candidate WHERE "id" = s."id";
  END LOOP;
END;
$$;

ALTER TABLE "site" ALTER COLUMN "code" SET NOT NULL;

-- site: 2 to 6 capital letters or digits; unique per builder with no deleted_at predicate, so a soft
-- deleted site's code is never reused.
ALTER TABLE "site" ADD CONSTRAINT "site_code_format" CHECK ("code" ~ '^[A-Z0-9]{2,6}$');

-- CreateIndex
CREATE UNIQUE INDEX "site_tenant_code_key" ON "site"("tenant_id", "code");

-- The code prints on every booking and receipt number, so it is frozen once the site has either.
CREATE FUNCTION "site_code_frozen"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."code" IS DISTINCT FROM OLD."code"
    AND (EXISTS (SELECT 1 FROM "booking" WHERE "site_id" = OLD."id")
      OR EXISTS (SELECT 1 FROM "payment" WHERE "site_id" = OLD."id")) THEN
    RAISE EXCEPTION 'site_code_frozen: site % has bookings or payments, so its code cannot change', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "site_code_frozen"
BEFORE UPDATE OF "code" ON "site"
FOR EACH ROW
EXECUTE FUNCTION "site_code_frozen"();

-- hold: a status and the fields that go with it always agree.
ALTER TABLE "hold" ADD CONSTRAINT "hold_token_nonnegative" CHECK ("token_paise" >= 0);
ALTER TABLE "hold" ADD CONSTRAINT "hold_ended_matches_status" CHECK (("status" = 'active') = ("ended_at" IS NULL));
ALTER TABLE "hold" ADD CONSTRAINT "hold_release_reason_matches" CHECK (("status" = 'released') = ("release_reason" IS NOT NULL));
ALTER TABLE "hold" ADD CONSTRAINT "hold_other_needs_note" CHECK ("release_reason" IS DISTINCT FROM 'other' OR btrim(coalesce("release_note", '')) <> '');
ALTER TABLE "hold" ADD CONSTRAINT "hold_booking_matches" CHECK (("status" = 'converted') = ("booking_id" IS NOT NULL));

-- Spec 0006: every change to a hold is recorded in the writing transaction, and its actor stamps
-- come from the audit context. The stamp is the table's only BEFORE trigger, so it runs last.
CREATE TRIGGER "hold_audit" AFTER INSERT OR UPDATE OR DELETE ON "hold" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "hold_stamp_actor" BEFORE INSERT OR UPDATE ON "hold" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();
