-- CreateEnum
CREATE TYPE "PriceListStatus" AS ENUM ('draft', 'published', 'withdrawn', 'discarded');

-- AlterTable
ALTER TABLE "booking" ADD COLUMN     "discount_reason" TEXT,
ADD COLUMN     "price_list_id" UUID;

-- AlterTable
ALTER TABLE "hold" ADD COLUMN     "price_list_id" UUID;

-- CreateTable
CREATE TABLE "price_list" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "PriceListStatus" NOT NULL DEFAULT 'draft',
    "based_on_id" UUID,
    "note" TEXT,
    "base_rate_paise_per_sqft" BIGINT,
    "premiums" JSONB NOT NULL DEFAULT '[]',
    "charges" JSONB NOT NULL DEFAULT '[]',
    "effective_from" TIMESTAMPTZ(3),
    "published_at" TIMESTAMPTZ(3),
    "published_by" TEXT,
    "withdrawn_at" TIMESTAMPTZ(3),
    "withdrawn_by" TEXT,
    "discarded_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,

    CONSTRAINT "price_list_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "price_list_site_id_status_effective_from_idx" ON "price_list"("site_id", "status", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "price_list_tenant_id_id_key" ON "price_list"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "price_list_tenant_id_site_id_id_key" ON "price_list"("tenant_id", "site_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "price_list_site_id_version_key" ON "price_list"("site_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "price_list_one_draft" ON "price_list"("site_id") WHERE (status = 'draft'::"PriceListStatus");

-- CreateIndex
CREATE UNIQUE INDEX "price_list_published_effective_key" ON "price_list"("site_id", "effective_from") WHERE (status = 'published'::"PriceListStatus");

-- AddForeignKey
ALTER TABLE "booking" ADD CONSTRAINT "booking_price_list_fk" FOREIGN KEY ("tenant_id", "site_id", "price_list_id") REFERENCES "price_list"("tenant_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hold" ADD CONSTRAINT "hold_price_list_fk" FOREIGN KEY ("tenant_id", "site_id", "price_list_id") REFERENCES "price_list"("tenant_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_list" ADD CONSTRAINT "price_list_tenant_id_site_id_fkey" FOREIGN KEY ("tenant_id", "site_id") REFERENCES "site"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_list" ADD CONSTRAINT "price_list_tenant_id_based_on_id_fkey" FOREIGN KEY ("tenant_id", "based_on_id") REFERENCES "price_list"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand written (spec 0010): Prisma's diff ignores these, so a rebuilt or squashed history must carry
-- them over. The presence test in packages/db (migration-guards.pg.test.ts) lists every name below.
-- Every clock reading here is date_trunc('milliseconds', clock_timestamp()), the form booked_at uses,
-- so a stored TIMESTAMPTZ(3) and a fresh reading never disagree by rounding (spec 0010, one instant rule).
-- ---------------------------------------------------------------------------

ALTER TABLE "price_list" ADD CONSTRAINT "price_list_note_length" CHECK ("note" IS NULL OR char_length("note") <= 120);
ALTER TABLE "price_list" ADD CONSTRAINT "price_list_base_rate_positive" CHECK ("base_rate_paise_per_sqft" IS NULL OR "base_rate_paise_per_sqft" > 0);
ALTER TABLE "price_list" ADD CONSTRAINT "price_list_premiums_array" CHECK (jsonb_typeof("premiums") = 'array');
ALTER TABLE "price_list" ADD CONSTRAINT "price_list_charges_array" CHECK (jsonb_typeof("charges") = 'array');
-- A version that was ever published carries its rate and its publish stamps.
ALTER TABLE "price_list" ADD CONSTRAINT "price_list_published_complete" CHECK (
  "status" IN ('draft', 'discarded')
  OR ("base_rate_paise_per_sqft" IS NOT NULL AND "effective_from" IS NOT NULL AND "published_at" IS NOT NULL AND "published_by" IS NOT NULL)
);
ALTER TABLE "price_list" ADD CONSTRAINT "price_list_effective_after_publish" CHECK ("effective_from" IS NULL OR "effective_from" >= "published_at");
ALTER TABLE "price_list" ADD CONSTRAINT "price_list_withdrawn_stamped" CHECK (("status" = 'withdrawn') = ("withdrawn_at" IS NOT NULL));
ALTER TABLE "price_list" ADD CONSTRAINT "price_list_discarded_stamped" CHECK (("status" = 'discarded') = ("discarded_at" IS NOT NULL));

-- The life of a version (spec 0010, state transitions): it starts as a draft; a draft may change its
-- content or move to published or discarded; a published version may only move to withdrawn, and only
-- while it is upcoming, changing nothing but its status and withdraw stamps; withdrawn and discarded
-- versions never change; nothing is deleted. Named to sort before price_list_stamp_actor, so the actor
-- stamp still runs last (spec 0006, AC-6).
CREATE FUNCTION "price_list_flow"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  moving CONSTANT text[] := ARRAY['status', 'withdrawn_at', 'withdrawn_by', 'updated_at', 'updated_by'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'price_list_flow: price lists are never deleted; withdraw or discard instead'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'draft' THEN
      RAISE EXCEPTION 'price_list_flow: a version starts as a draft'
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF (NEW."tenant_id", NEW."site_id", NEW."version", NEW."based_on_id")
    IS DISTINCT FROM (OLD."tenant_id", OLD."site_id", OLD."version", OLD."based_on_id") THEN
    RAISE EXCEPTION 'price_list_flow: a version''s site, number, and source never change (version %)', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF OLD."status" = 'draft' THEN
    IF NEW."status" NOT IN ('draft', 'published', 'discarded') THEN
      RAISE EXCEPTION 'price_list_flow: draft -> % is not allowed (version %)', NEW."status", OLD."id"
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."status" = 'published' THEN
    IF NEW."status" <> 'withdrawn' OR (to_jsonb(NEW) - moving) IS DISTINCT FROM (to_jsonb(OLD) - moving) THEN
      RAISE EXCEPTION 'price_list_flow: a published version never changes; it may only be withdrawn while upcoming (version %)', OLD."id"
        USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD."effective_from" <= date_trunc('milliseconds', clock_timestamp()) THEN
      RAISE EXCEPTION 'price_list_flow: only an upcoming version can be withdrawn (version %)', OLD."id"
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'price_list_flow: a % version never changes (version %)', OLD."status", OLD."id"
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "price_list_flow"
BEFORE INSERT OR UPDATE OR DELETE ON "price_list"
FOR EACH ROW
EXECUTE FUNCTION "price_list_flow"();

CREATE TRIGGER "price_list_audit" AFTER INSERT OR UPDATE OR DELETE ON "price_list" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "price_list_stamp_actor" BEFORE INSERT OR UPDATE ON "price_list" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();

-- Every hold, by any path present or future, records the list in force at its insert (AC-12): the
-- latest published effective_from at or before the instant, or null. Any value sent is ignored.
CREATE FUNCTION "hold_price_list_fill"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  SELECT "id" INTO NEW."price_list_id"
  FROM "price_list"
  WHERE "tenant_id" = NEW."tenant_id" AND "site_id" = NEW."site_id" AND "status" = 'published'
    AND "effective_from" <= date_trunc('milliseconds', clock_timestamp())
  ORDER BY "effective_from" DESC
  LIMIT 1;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "hold_price_list_fill"
BEFORE INSERT ON "hold"
FOR EACH ROW
EXECUTE FUNCTION "hold_price_list_fill"();

-- A hold keeps the list it began under, so the buyer pays the price they held at.
CREATE FUNCTION "hold_price_list_frozen"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."price_list_id" IS DISTINCT FROM OLD."price_list_id" THEN
    RAISE EXCEPTION 'hold_price_list_frozen: a hold keeps the price list it began under'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "hold_price_list_frozen"
BEFORE UPDATE ON "hold"
FOR EACH ROW
EXECUTE FUNCTION "hold_price_list_frozen"();

-- A discount always has its reason, and only a discount has one (AC-13).
ALTER TABLE "booking" ADD CONSTRAINT "booking_discount_reason" CHECK (
  ("discount_paise" = 0) = ("discount_reason" IS NULL)
  AND ("discount_reason" IS NULL OR char_length("discount_reason") <= 200)
);

-- Every booking from spec 0010 on carries the list it was priced with, its list price, and its frozen
-- breakup (AC-15). Rows booked before stay as they are; only inserts are checked.
CREATE FUNCTION "booking_priced"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."price_list_id" IS NULL OR NEW."list_price_paise" IS NULL OR NEW."price_snapshot" IS NULL THEN
    RAISE EXCEPTION 'booking_priced: a booking carries its price list, list price, and price snapshot'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "booking_priced"
BEFORE INSERT ON "booking"
FOR EACH ROW
EXECUTE FUNCTION "booking_priced"();

-- Replaces spec 0003's function (same trigger): the list a booking was priced with and the reason for
-- its discount join the frozen sale terms.
CREATE OR REPLACE FUNCTION "booking_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  frozen CONSTANT text[] := ARRAY[
    'tenant_id', 'site_id', 'plot_id', 'customer_id', 'number', 'booked_at', 'previous_booking_id',
    'total_paise', 'list_price_paise', 'discount_paise', 'price_snapshot', 'price_list_id', 'discount_reason'
  ];
  changed text[];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'booking_immutable: bookings are never deleted; move the status instead'
      USING ERRCODE = 'restrict_violation';
  END IF;
  SELECT array_agg(field ORDER BY field) INTO changed
  FROM unnest(frozen) AS field
  WHERE to_jsonb(NEW) -> field IS DISTINCT FROM to_jsonb(OLD) -> field;
  IF changed IS NOT NULL THEN
    RAISE EXCEPTION 'booking_immutable: the sale terms of a booking never change (tried: %); a transfer or swap makes a new booking', array_to_string(changed, ', ')
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

