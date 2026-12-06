-- CreateEnum
CREATE TYPE "RequestType" AS ENUM ('reserved_plot_booking');

-- CreateEnum
CREATE TYPE "RequestStatus" AS ENUM ('open', 'approved', 'rejected', 'withdrawn');

-- CreateEnum
CREATE TYPE "RequestCloseReason" AS ENUM ('another_approved', 'plot_changed');

-- AlterTable
ALTER TABLE "booking" ADD COLUMN     "site_owner_id" UUID;

-- AlterTable
ALTER TABLE "hold" ADD COLUMN     "restore_status" "PlotStatus";

-- AlterTable
ALTER TABLE "plot" ADD COLUMN     "site_owner_id" UUID;

-- CreateTable
CREATE TABLE "request" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "type" "RequestType" NOT NULL,
    "status" "RequestStatus" NOT NULL DEFAULT 'open',
    "plot_id" UUID,
    "customer_id" UUID,
    "site_owner_id" UUID,
    "hold_id" UUID,
    "broker_id" TEXT,
    "note" TEXT,
    "requested_by" TEXT NOT NULL,
    "decided_by" TEXT,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,
    "close_reason" "RequestCloseReason",
    "payload" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,

    CONSTRAINT "request_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "request_tenant_id_site_id_status_created_at_idx" ON "request"("tenant_id", "site_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "request_customer_id_status_idx" ON "request"("customer_id", "status");

-- CreateIndex
CREATE INDEX "request_requested_by_idx" ON "request"("requested_by");

-- CreateIndex
CREATE INDEX "request_plot_id_status_idx" ON "request"("plot_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "request_tenant_id_id_key" ON "request"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "request_tenant_id_hold_id_key" ON "request"("tenant_id", "hold_id");

-- CreateIndex
CREATE UNIQUE INDEX "request_open_plot_buyer_key" ON "request"("plot_id", "customer_id") WHERE ((status = 'open'::"RequestStatus") AND (type = 'reserved_plot_booking'::"RequestType"));

-- CreateIndex
CREATE INDEX "plot_site_owner_id_idx" ON "plot"("site_owner_id");

-- CreateIndex
CREATE UNIQUE INDEX "site_owner_tenant_site_id_key" ON "site_owner"("tenant_id", "site_id", "id");

-- AddForeignKey
ALTER TABLE "booking" ADD CONSTRAINT "booking_site_owner_fk" FOREIGN KEY ("tenant_id", "site_id", "site_owner_id") REFERENCES "site_owner"("tenant_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "request" ADD CONSTRAINT "request_tenant_id_site_id_fkey" FOREIGN KEY ("tenant_id", "site_id") REFERENCES "site"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "request" ADD CONSTRAINT "request_tenant_id_site_id_plot_id_fkey" FOREIGN KEY ("tenant_id", "site_id", "plot_id") REFERENCES "plot"("tenant_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "request" ADD CONSTRAINT "request_tenant_id_customer_id_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customer"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "request" ADD CONSTRAINT "request_site_owner_fk" FOREIGN KEY ("tenant_id", "site_id", "site_owner_id") REFERENCES "site_owner"("tenant_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "request" ADD CONSTRAINT "request_tenant_id_hold_id_fkey" FOREIGN KEY ("tenant_id", "hold_id") REFERENCES "hold"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "request" ADD CONSTRAINT "request_broker_id_fkey" FOREIGN KEY ("broker_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plot" ADD CONSTRAINT "plot_site_owner_fk" FOREIGN KEY ("tenant_id", "site_id", "site_owner_id") REFERENCES "site_owner"("tenant_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand written (spec 0014): Prisma's diff ignores these, so a rebuilt or squashed history must carry
-- them over. The presence test in packages/db (migration-guards.pg.test.ts) lists every name below.
-- ---------------------------------------------------------------------------

-- Existing rows, before the checks: a plot that is not Reserved, Held, Booked, or Blocked keeps no reason or note.
UPDATE "plot" SET "reserved_reason" = NULL, "reserved_note" = NULL
WHERE "status" NOT IN ('reserved', 'held', 'booked', 'blocked')
  AND ("reserved_reason" IS NOT NULL OR "reserved_note" IS NOT NULL);

-- No code has ever set owner_share (spec 0003), so such a plot was written by hand and has no owner to tag: a person
-- needs to look at it before this migration can add plot_set_aside_fields.
DO $$
DECLARE
  found integer;
BEGIN
  SELECT count(*) INTO found FROM "plot" WHERE "status" = 'owner_share';
  IF found > 0 THEN
    RAISE EXCEPTION 'reserved_owner_share: % plots are owner_share with no owner; set each to another status first', found;
  END IF;
END;
$$;

-- plot: the set aside fields match the status. Held, Booked, and Blocked keep whatever they had, so a release
-- restores it (AC-16); every move to Available clears all three in the same statement (movePlot).
ALTER TABLE "plot" ADD CONSTRAINT "plot_set_aside_fields" CHECK (
  CASE "status"
    WHEN 'available' THEN "reserved_reason" IS NULL AND "reserved_note" IS NULL AND "site_owner_id" IS NULL
    WHEN 'reserved' THEN "site_owner_id" IS NULL
    WHEN 'owner_share' THEN "site_owner_id" IS NOT NULL AND "reserved_reason" IS NULL
    WHEN 'not_for_sale' THEN "reserved_reason" IS NULL AND "site_owner_id" IS NULL
    ELSE true
  END
);
ALTER TABLE "plot" ADD CONSTRAINT "plot_reserved_note_length" CHECK ("reserved_note" IS NULL OR char_length("reserved_note") <= 500);

-- hold: only a set aside status is ever restored.
ALTER TABLE "hold" ADD CONSTRAINT "hold_restore_status" CHECK ("restore_status" IS NULL OR "restore_status" IN ('reserved', 'owner_share'));

-- request: a reserved plot request names its plot and buyer; decided exactly when not open; approved exactly when it
-- names its hold; a system close names no decider; a person's rejection carries a 5 to 500 character reason (a missing
-- reason counts as empty, so the check cannot pass on NULL); notes stay within 500 characters.
ALTER TABLE "request" ADD CONSTRAINT "request_reserved_plot_shape" CHECK ("type" <> 'reserved_plot_booking' OR ("plot_id" IS NOT NULL AND "customer_id" IS NOT NULL));
ALTER TABLE "request" ADD CONSTRAINT "request_decided_matches_status" CHECK (("status" = 'open') = ("decided_at" IS NULL));
ALTER TABLE "request" ADD CONSTRAINT "request_approved_has_hold" CHECK (("status" = 'approved') = ("hold_id" IS NOT NULL));
ALTER TABLE "request" ADD CONSTRAINT "request_close_reason_system" CHECK ("close_reason" IS NULL OR ("status" = 'rejected' AND "decided_by" IS NULL));
ALTER TABLE "request" ADD CONSTRAINT "request_reject_reason" CHECK ("status" <> 'rejected' OR "close_reason" IS NOT NULL OR coalesce(char_length(btrim("decision_note")), 0) BETWEEN 5 AND 500);
ALTER TABLE "request" ADD CONSTRAINT "request_note_length" CHECK ("note" IS NULL OR char_length("note") <= 500);
ALTER TABLE "request" ADD CONSTRAINT "request_decision_note_length" CHECK ("decision_note" IS NULL OR char_length("decision_note") <= 500);

-- The audit trail (spec 0006) on the new table.
CREATE TRIGGER "request_audit" AFTER INSERT OR UPDATE OR DELETE ON "request" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "request_stamp_actor" BEFORE INSERT OR UPDATE ON "request" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();

