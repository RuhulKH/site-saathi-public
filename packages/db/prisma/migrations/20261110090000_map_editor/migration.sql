-- Hand edited (spec 0007): run as the owner, so the new tables fall under spec 0006's default
-- privileges (the app login gets SELECT, INSERT, UPDATE on them) and their triggers call the owner's
-- audit functions.
DO $$
BEGIN
  IF current_user <> 'site_saathi_owner' THEN
    RAISE EXCEPTION 'map_editor: migrations run as site_saathi_owner (MIGRATE_DATABASE_URL), not %.', current_user;
  END IF;
END;
$$;
-- CreateEnum
CREATE TYPE "MapStatus" AS ENUM ('draft', 'published', 'archived', 'discarded');

-- CreateEnum
CREATE TYPE "MapPrepStatus" AS ENUM ('pending', 'ready', 'failed');

-- CreateEnum
CREATE TYPE "MapShapeKind" AS ENUM ('plot', 'road', 'garden', 'amenity', 'other');

-- CreateTable
CREATE TABLE "layout_map" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "MapStatus" NOT NULL DEFAULT 'draft',
    "based_on_id" UUID,
    "source_file_id" UUID NOT NULL,
    "source_pages" INTEGER,
    "background_file_id" UUID,
    "prep_status" "MapPrepStatus" NOT NULL DEFAULT 'pending',
    "prep_error" TEXT,
    "canvas_width" INTEGER,
    "canvas_height" INTEGER,
    "scale_ft_per_unit" DECIMAL(14,8),
    "scale_line" JSONB,
    "north_deg" DECIMAL(5,2),
    "labels" JSONB NOT NULL DEFAULT '[]',
    "summary" JSONB NOT NULL DEFAULT '[]',
    "expected_ranges" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "acknowledgements" JSONB NOT NULL DEFAULT '[]',
    "published_at" TIMESTAMPTZ(3),
    "published_by" TEXT,
    "archived_at" TIMESTAMPTZ(3),
    "discarded_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,

    CONSTRAINT "layout_map_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "map_draft" (
    "layout_map_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "doc" JSONB NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "lock_holder_id" TEXT,
    "lock_token" UUID,
    "lock_seen_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by" TEXT,

    CONSTRAINT "map_draft_pkey" PRIMARY KEY ("layout_map_id")
);

-- CreateTable
CREATE TABLE "map_shape" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "layout_map_id" UUID NOT NULL,
    "kind" "MapShapeKind" NOT NULL,
    "plot_id" UUID,
    "label" TEXT,
    "polygon" JSONB NOT NULL,

    CONSTRAINT "map_shape_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "layout_map_tenant_id_id_key" ON "layout_map"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "layout_map_site_id_version_key" ON "layout_map"("site_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "layout_map_one_draft" ON "layout_map"("site_id") WHERE (status = 'draft'::"MapStatus");

-- CreateIndex
CREATE UNIQUE INDEX "layout_map_one_published" ON "layout_map"("site_id") WHERE (status = 'published'::"MapStatus");

-- CreateIndex
CREATE UNIQUE INDEX "map_draft_tenant_id_layout_map_id_key" ON "map_draft"("tenant_id", "layout_map_id");

-- CreateIndex
CREATE INDEX "map_shape_layout_map_id_idx" ON "map_shape"("layout_map_id");

-- CreateIndex
CREATE UNIQUE INDEX "map_shape_layout_map_id_plot_id_key" ON "map_shape"("layout_map_id", "plot_id") WHERE (plot_id IS NOT NULL);

-- AddForeignKey
ALTER TABLE "layout_map" ADD CONSTRAINT "layout_map_tenant_id_site_id_fkey" FOREIGN KEY ("tenant_id", "site_id") REFERENCES "site"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "layout_map" ADD CONSTRAINT "layout_map_tenant_id_based_on_id_fkey" FOREIGN KEY ("tenant_id", "based_on_id") REFERENCES "layout_map"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "layout_map" ADD CONSTRAINT "layout_map_source_file_id_fkey" FOREIGN KEY ("source_file_id") REFERENCES "stored_file"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "layout_map" ADD CONSTRAINT "layout_map_background_file_id_fkey" FOREIGN KEY ("background_file_id") REFERENCES "stored_file"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "map_draft" ADD CONSTRAINT "map_draft_tenant_id_layout_map_id_fkey" FOREIGN KEY ("tenant_id", "layout_map_id") REFERENCES "layout_map"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "map_draft" ADD CONSTRAINT "map_draft_lock_holder_id_fkey" FOREIGN KEY ("lock_holder_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "map_shape" ADD CONSTRAINT "map_shape_tenant_id_layout_map_id_fkey" FOREIGN KEY ("tenant_id", "layout_map_id") REFERENCES "layout_map"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "map_shape" ADD CONSTRAINT "map_shape_tenant_id_site_id_plot_id_fkey" FOREIGN KEY ("tenant_id", "site_id", "plot_id") REFERENCES "plot"("tenant_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Hand written (spec 0007): the CHECKs, triggers, and grant Prisma cannot express. Prisma's diff
-- ignores them, so a rebuilt or squashed history must carry them over. The presence test in
-- packages/db (migration-guards.pg.test.ts) lists every name below.
-- ---------------------------------------------------------------------------

-- layout_map: positive numbers, and each status and prep state carries the fields that go with it.
ALTER TABLE "layout_map" ADD CONSTRAINT "layout_map_version_positive" CHECK ("version" > 0);
ALTER TABLE "layout_map" ADD CONSTRAINT "layout_map_scale_positive" CHECK ("scale_ft_per_unit" IS NULL OR "scale_ft_per_unit" > 0);
ALTER TABLE "layout_map" ADD CONSTRAINT "layout_map_canvas_positive" CHECK (("canvas_width" IS NULL OR "canvas_width" > 0) AND ("canvas_height" IS NULL OR "canvas_height" > 0));
ALTER TABLE "layout_map" ADD CONSTRAINT "layout_map_north_range" CHECK ("north_deg" IS NULL OR ("north_deg" >= 0 AND "north_deg" < 360));
ALTER TABLE "layout_map" ADD CONSTRAINT "layout_map_ready_complete" CHECK ("prep_status" <> 'ready' OR ("background_file_id" IS NOT NULL AND "canvas_width" IS NOT NULL AND "canvas_height" IS NOT NULL));
ALTER TABLE "layout_map" ADD CONSTRAINT "layout_map_failed_reason" CHECK (("prep_status" = 'failed') = ("prep_error" IS NOT NULL));
ALTER TABLE "layout_map" ADD CONSTRAINT "layout_map_published_complete" CHECK ("status" NOT IN ('published', 'archived') OR ("scale_ft_per_unit" IS NOT NULL AND "published_at" IS NOT NULL AND "published_by" IS NOT NULL));
ALTER TABLE "layout_map" ADD CONSTRAINT "layout_map_archived_at" CHECK (("status" = 'archived') = ("archived_at" IS NOT NULL));
ALTER TABLE "layout_map" ADD CONSTRAINT "layout_map_discarded_at" CHECK (("status" = 'discarded') = ("discarded_at" IS NOT NULL));

-- Only draft -> published, draft -> discarded, and published -> archived. Identity never changes, prep
-- fields change only while the version is a draft, and a version's content is frozen once it leaves
-- draft. Named so it runs before layout_map_stamp_actor (BEFORE triggers fire in name order, and the
-- actor stamp runs last on every stamped table, spec 0006).
CREATE FUNCTION "layout_map_flow"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."status" IS DISTINCT FROM OLD."status"
    AND NOT ((OLD."status" = 'draft' AND NEW."status" IN ('published', 'discarded'))
      OR (OLD."status" = 'published' AND NEW."status" = 'archived')) THEN
    RAISE EXCEPTION 'layout_map_flow: % -> % is not allowed (version %)', OLD."status", NEW."status", OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF (NEW."tenant_id", NEW."site_id", NEW."version", NEW."source_file_id", NEW."based_on_id")
    IS DISTINCT FROM (OLD."tenant_id", OLD."site_id", OLD."version", OLD."source_file_id", OLD."based_on_id") THEN
    RAISE EXCEPTION 'layout_map_flow: a version''s site, number, and source never change (version %)', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF (NEW."prep_status", NEW."prep_error", NEW."source_pages", NEW."canvas_width", NEW."canvas_height")
      IS DISTINCT FROM (OLD."prep_status", OLD."prep_error", OLD."source_pages", OLD."canvas_width", OLD."canvas_height")
    AND NOT (OLD."status" = 'draft' AND NEW."status" = 'draft') THEN
    RAISE EXCEPTION 'layout_map_flow: preparation fields change only while the version is a draft (version %)', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF OLD."status" <> 'draft'
    AND (NEW."scale_ft_per_unit", NEW."scale_line", NEW."north_deg", NEW."labels", NEW."summary",
         NEW."expected_ranges", NEW."acknowledgements", NEW."background_file_id", NEW."published_at", NEW."published_by")
      IS DISTINCT FROM (OLD."scale_ft_per_unit", OLD."scale_line", OLD."north_deg", OLD."labels", OLD."summary",
         OLD."expected_ranges", OLD."acknowledgements", OLD."background_file_id", OLD."published_at", OLD."published_by") THEN
    RAISE EXCEPTION 'layout_map_flow: a % version never changes its content (version %)', OLD."status", OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "layout_map_flow"
BEFORE UPDATE ON "layout_map"
FOR EACH ROW
EXECUTE FUNCTION "layout_map_flow"();

-- map_draft: the edit lock is all or nothing, and a document exists only for a draft version.
ALTER TABLE "map_draft" ADD CONSTRAINT "map_draft_lock_complete" CHECK (("lock_holder_id" IS NULL) = ("lock_token" IS NULL) AND ("lock_token" IS NULL) = ("lock_seen_at" IS NULL));
ALTER TABLE "map_draft" ADD CONSTRAINT "map_draft_revision_not_negative" CHECK ("revision" >= 0);

CREATE FUNCTION "map_draft_parent_draft"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "layout_map" WHERE "id" = NEW."layout_map_id" AND "status" = 'draft') THEN
    RAISE EXCEPTION 'map_draft_parent_draft: version % is not a draft', NEW."layout_map_id"
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "map_draft_parent_draft"
BEFORE INSERT OR UPDATE ON "map_draft"
FOR EACH ROW
EXECUTE FUNCTION "map_draft_parent_draft"();

-- map_shape: a plot shape links a plot and nothing else does; shapes are frozen once written.
ALTER TABLE "map_shape" ADD CONSTRAINT "map_shape_plot_link" CHECK (("kind" = 'plot') = ("plot_id" IS NOT NULL));
ALTER TABLE "map_shape" ADD CONSTRAINT "map_shape_label_length" CHECK ("label" IS NULL OR char_length("label") <= 60);
ALTER TABLE "map_shape" ADD CONSTRAINT "map_shape_polygon_array" CHECK (jsonb_typeof("polygon") = 'array');

CREATE FUNCTION "map_shape_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'map_shape_immutable: published shapes are never changed or deleted (% refused)', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "map_shape_immutable"
BEFORE UPDATE OR DELETE ON "map_shape"
FOR EACH ROW
EXECUTE FUNCTION "map_shape_immutable"();

-- Spec 0006: every change to a version is recorded in the writing transaction, with actor stamps from
-- the audit context. map_draft (working copy) and map_shape (written once, inside the audited publish)
-- are excluded and named in the presence test.
CREATE TRIGGER "layout_map_audit" AFTER INSERT OR UPDATE OR DELETE ON "layout_map" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "layout_map_stamp_actor" BEFORE INSERT OR UPDATE ON "layout_map" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();

-- The draft row is deleted in the publish and discard transactions; spec 0006's default privileges
-- grant only SELECT, INSERT, and UPDATE.
GRANT DELETE ON "map_draft" TO site_saathi_app;
