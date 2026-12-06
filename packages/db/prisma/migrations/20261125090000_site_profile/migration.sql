-- CreateEnum
CREATE TYPE "SiteApprovalKind" AS ENUM ('rera', 'na_order', 'layout_approval', 'other');

-- AlterTable (the old address, rera_number, and approvals columns are dropped at the end, after the data move)
ALTER TABLE "site" ADD COLUMN     "address_district" TEXT,
ADD COLUMN     "address_line" TEXT,
ADD COLUMN     "address_locality" TEXT,
ADD COLUMN     "address_pin" TEXT,
ADD COLUMN     "address_state" TEXT,
ADD COLUMN     "address_taluka" TEXT,
ADD COLUMN     "status_changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateTable
CREATE TABLE "site_approval" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "kind" "SiteApprovalKind" NOT NULL,
    "label" TEXT,
    "number" TEXT NOT NULL,
    "issued_on" DATE,
    "expires_on" DATE,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,
    "deleted_at" TIMESTAMPTZ(3),
    "deleted_by" TEXT,

    CONSTRAINT "site_approval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "site_owner" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "user_id" TEXT NOT NULL,
    "share_pct" DECIMAL(5,2) NOT NULL,
    "can_approve_reserved" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,
    "deleted_at" TIMESTAMPTZ(3),
    "deleted_by" TEXT,

    CONSTRAINT "site_owner_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "site_approval_tenant_id_id_key" ON "site_approval"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "site_approval_kind_key" ON "site_approval"("site_id", "kind") WHERE ((kind <> 'other'::"SiteApprovalKind") AND (deleted_at IS NULL));

-- CreateIndex
CREATE UNIQUE INDEX "site_approval_label_key" ON "site_approval"("site_id", "label") WHERE ((kind = 'other'::"SiteApprovalKind") AND (deleted_at IS NULL));

-- CreateIndex
CREATE INDEX "site_owner_user_id_idx" ON "site_owner"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "site_owner_tenant_id_id_key" ON "site_owner"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "site_owner_user_key" ON "site_owner"("site_id", "user_id") WHERE (deleted_at IS NULL);

-- AddForeignKey
ALTER TABLE "site_approval" ADD CONSTRAINT "site_approval_tenant_id_site_id_fkey" FOREIGN KEY ("tenant_id", "site_id") REFERENCES "site"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "site_owner" ADD CONSTRAINT "site_owner_tenant_id_site_id_fkey" FOREIGN KEY ("tenant_id", "site_id") REFERENCES "site"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "site_owner" ADD CONSTRAINT "site_owner_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand written (spec 0012): Prisma's diff ignores these, so a rebuilt or squashed history must carry
-- them over. The presence test in packages/db (migration-guards.pg.test.ts) lists every name below.
-- ---------------------------------------------------------------------------

-- site: the address parts the app limits are also shaped here; a location is both coordinates or none.
ALTER TABLE "site" ADD CONSTRAINT "site_address_state_format" CHECK ("address_state" ~ '^[A-Z]{2}$');
ALTER TABLE "site" ADD CONSTRAINT "site_address_pin_format" CHECK ("address_pin" ~ '^[1-9][0-9]{5}$');
ALTER TABLE "site" ADD CONSTRAINT "site_location_pair" CHECK (("lat" IS NULL) = ("lng" IS NULL));
ALTER TABLE "site" ADD CONSTRAINT "site_location_range" CHECK ("lat" BETWEEN -90 AND 90 AND "lng" BETWEEN -180 AND 180);
ALTER TABLE "site" ADD CONSTRAINT "site_total_area_positive" CHECK ("total_area_sqft" > 0);

-- The slug is the launch page's address (#20), so it is frozen once the site leaves draft (AC-3). Named to
-- sort before site_stamp_actor, which must stay the last BEFORE trigger (spec 0006, AC-6).
CREATE FUNCTION "site_slug_frozen"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."slug" IS DISTINCT FROM OLD."slug" AND OLD."status" <> 'draft' THEN
    RAISE EXCEPTION 'site_slug_frozen: site % has left draft, so its slug cannot change', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "site_slug_frozen"
BEFORE UPDATE OF "slug" ON "site"
FOR EACH ROW
EXECUTE FUNCTION "site_slug_frozen"();

-- site_approval: a label exactly on the admin's own kind; an expiry never before the issue date.
ALTER TABLE "site_approval" ADD CONSTRAINT "site_approval_label_rule" CHECK (("kind" = 'other') = ("label" IS NOT NULL));
ALTER TABLE "site_approval" ADD CONSTRAINT "site_approval_dates" CHECK ("expires_on" >= "issued_on");

-- site_owner: a share is above 0 and at most 100.
ALTER TABLE "site_owner" ADD CONSTRAINT "site_owner_share_range" CHECK ("share_pct" > 0 AND "share_pct" <= 100);

-- At commit: a site's live shares total exactly 100.00, or it has no live owners (AC-9). A failure is a bug in
-- the caller (sites.setOwners checks the total first), so it surfaces as a server error, never an outcome.
CREATE FUNCTION "site_owner_shares_total"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  target uuid;
  live_count integer;
  total numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN
    target := OLD."site_id";
  ELSE
    target := NEW."site_id";
  END IF;
  SELECT count(*), coalesce(sum("share_pct"), 0) INTO live_count, total
  FROM "site_owner" WHERE "site_id" = target AND "deleted_at" IS NULL;
  IF live_count > 0 AND total <> 100.00 THEN
    RAISE EXCEPTION 'site_owner_shares_total: site % has live owner shares totalling %, not 100.00', target, total
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "site_owner_shares_total"
AFTER INSERT OR UPDATE OR DELETE ON "site_owner"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "site_owner_shares_total"();

-- A plot turning live Available on a Sold out site moves the site back to Launched in the same transaction
-- (AC-13): a cancellation, an unblock, a release from Reserved or Not for sale, or a new plot from a publish.
-- SKIP LOCKED: the freeing transaction usually already holds the site row FOR SHARE (hold release does), so a
-- plain update would upgrade that lock, and two frees at once could deadlock. A row another transaction holds is
-- left Sold out for the minute sweep. The change is audited under the freeing transaction's action.
CREATE FUNCTION "site_reopen_on_free_plot"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."status" = 'available' AND NEW."deleted_at" IS NULL
    AND (TG_OP = 'INSERT' OR OLD."status" IS DISTINCT FROM 'available' OR OLD."deleted_at" IS NOT NULL) THEN
    UPDATE "site" SET "status" = 'launched', "status_changed_at" = now(), "updated_at" = now()
    WHERE "id" = (
      SELECT "id" FROM "site"
      WHERE "id" = NEW."site_id" AND "tenant_id" = NEW."tenant_id" AND "status" = 'sold_out' AND "deleted_at" IS NULL
      FOR NO KEY UPDATE SKIP LOCKED
    );
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER "site_reopen_on_free_plot"
AFTER INSERT OR UPDATE OF "status", "deleted_at" ON "plot"
FOR EACH ROW
EXECUTE FUNCTION "site_reopen_on_free_plot"();

-- The audit trail (spec 0006) on both new tables.
CREATE TRIGGER "site_approval_audit" AFTER INSERT OR UPDATE OR DELETE ON "site_approval" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "site_owner_audit" AFTER INSERT OR UPDATE OR DELETE ON "site_owner" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "site_approval_stamp_actor" BEFORE INSERT OR UPDATE ON "site_approval" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();
CREATE TRIGGER "site_owner_stamp_actor" BEFORE INSERT OR UPDATE ON "site_owner" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();

-- Data move (AC-22): the free text address becomes the address line, each RERA number a live rera approval,
-- and every site's status counts from its last change. `approvals` is {} everywhere and goes unread.
UPDATE "site" SET
  "status_changed_at" = "updated_at",
  "address_line" = left(NULLIF(btrim("address"), ''), 200);

INSERT INTO "site_approval" ("tenant_id", "site_id", "kind", "number")
SELECT "tenant_id", "id", 'rera', left(btrim("rera_number"), 100)
FROM "site"
WHERE btrim(coalesce("rera_number", '')) <> '';

-- AlterTable
ALTER TABLE "site" DROP COLUMN "address",
DROP COLUMN "approvals",
DROP COLUMN "rera_number";
