-- CreateEnum
CREATE TYPE "AllocationEndReason" AS ENUM ('removed', 'replaced', 'expired', 'broker_left', 'plot_removed');

-- CreateTable
CREATE TABLE "broker_allocation" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "plot_id" UUID NOT NULL,
    "broker_id" TEXT NOT NULL,
    "exclusive" BOOLEAN NOT NULL,
    "expires_at" TIMESTAMPTZ(3),
    "ended_at" TIMESTAMPTZ(3),
    "ended_by" TEXT,
    "end_reason" "AllocationEndReason",
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,

    CONSTRAINT "broker_allocation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "broker_allocation_site_broker_live" ON "broker_allocation"("site_id", "broker_id") WHERE (ended_at IS NULL);

-- CreateIndex
CREATE INDEX "broker_allocation_plot_live" ON "broker_allocation"("plot_id") WHERE (ended_at IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "broker_allocation_tenant_id_id_key" ON "broker_allocation"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "broker_allocation_live_unique" ON "broker_allocation"("plot_id", "broker_id") WHERE (ended_at IS NULL);

-- AddForeignKey
ALTER TABLE "broker_allocation" ADD CONSTRAINT "broker_allocation_tenant_id_site_id_fkey" FOREIGN KEY ("tenant_id", "site_id") REFERENCES "site"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "broker_allocation" ADD CONSTRAINT "broker_allocation_tenant_id_site_id_plot_id_fkey" FOREIGN KEY ("tenant_id", "site_id", "plot_id") REFERENCES "plot"("tenant_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "broker_allocation" ADD CONSTRAINT "broker_allocation_broker_id_fkey" FOREIGN KEY ("broker_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "broker_allocation" ADD CONSTRAINT "broker_allocation_ended_by_fkey" FOREIGN KEY ("ended_by") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Hand written (spec 0015): Prisma's diff ignores these, so a rebuilt or squashed history must carry
-- them over. The presence test in packages/db (migration-guards.pg.test.ts) lists every name below.
-- ---------------------------------------------------------------------------

-- An ended row names its reason, and only an ended row names who ended it (empty when the system did).
ALTER TABLE "broker_allocation" ADD CONSTRAINT "broker_allocation_end_fields" CHECK (
  ("ended_at" IS NULL) = ("end_reason" IS NULL) AND ("ended_at" IS NOT NULL OR "ended_by" IS NULL)
);

-- A plot's unended rows are exactly one exclusive row, or only shared ones, never a mix (AC-2). Checked at commit, so
-- a save may end, turn shared, and insert rows in any order. It ignores expires_at: every write path ends a plot's
-- expired rows first, so a row past its expiry and not yet swept still counts here.
CREATE FUNCTION "broker_allocation_one_mode"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  unended integer;
  exclusive_rows integer;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE "exclusive") INTO unended, exclusive_rows
  FROM "broker_allocation" WHERE "plot_id" = NEW."plot_id" AND "ended_at" IS NULL;
  IF exclusive_rows > 0 AND unended > 1 THEN
    RAISE EXCEPTION 'broker_allocation_one_mode: plot % has % unended allocations, % of them exclusive', NEW."plot_id", unended, exclusive_rows
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "broker_allocation_one_mode"
AFTER INSERT OR UPDATE ON "broker_allocation"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "broker_allocation_one_mode"();

-- A broker's membership of the site ending ends their unended rows there in the same transaction (AC-14), audited
-- under that transaction's action. The rows are taken in id order, like every writer of broker_allocation, so two
-- writers never take them in different orders.
CREATE FUNCTION "site_member_end_allocations"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."role" = 'broker' AND OLD."deleted_at" IS NULL AND NEW."deleted_at" IS NOT NULL THEN
    WITH ending AS (
      SELECT "id" FROM "broker_allocation"
      WHERE "tenant_id" = NEW."tenant_id" AND "site_id" = NEW."site_id" AND "broker_id" = NEW."user_id" AND "ended_at" IS NULL
      ORDER BY "id"
      FOR UPDATE
    )
    UPDATE "broker_allocation" AS a
    SET "ended_at" = now(), "end_reason" = 'broker_left', "ended_by" = NEW."deleted_by", "updated_at" = now()
    FROM ending WHERE a."id" = ending."id";
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER "site_member_end_allocations"
AFTER UPDATE OF "deleted_at" ON "site_member"
FOR EACH ROW
EXECUTE FUNCTION "site_member_end_allocations"();

-- A map publish removing a plot ends its unended rows in the publish transaction (AC-14). A publish removes only
-- Available or Not for sale plots with no hold or booking (spec 0007), so a booked plot's allocation stays.
CREATE FUNCTION "plot_end_allocations"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."deleted_at" IS NULL AND NEW."deleted_at" IS NOT NULL THEN
    WITH ending AS (
      SELECT "id" FROM "broker_allocation"
      WHERE "tenant_id" = NEW."tenant_id" AND "plot_id" = NEW."id" AND "ended_at" IS NULL
      ORDER BY "id"
      FOR UPDATE
    )
    UPDATE "broker_allocation" AS a
    SET "ended_at" = now(), "end_reason" = 'plot_removed', "ended_by" = NEW."deleted_by", "updated_at" = now()
    FROM ending WHERE a."id" = ending."id";
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER "plot_end_allocations"
AFTER UPDATE OF "deleted_at" ON "plot"
FOR EACH ROW
EXECUTE FUNCTION "plot_end_allocations"();

-- The audit trail (spec 0006) on the new table.
CREATE TRIGGER "broker_allocation_audit" AFTER INSERT OR UPDATE OR DELETE ON "broker_allocation" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "broker_allocation_stamp_actor" BEFORE INSERT OR UPDATE ON "broker_allocation" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();
