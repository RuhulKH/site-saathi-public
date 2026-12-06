-- AlterTable
ALTER TABLE "layout_map" ADD COLUMN     "preview_file_id" UUID;

-- AlterTable
ALTER TABLE "site" ADD COLUMN     "show_plan" BOOLEAN NOT NULL DEFAULT true;

-- CreateIndex
CREATE UNIQUE INDEX "stored_file_tenant_id_id_key" ON "stored_file"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "layout_map" ADD CONSTRAINT "layout_map_preview_file_fk" FOREIGN KEY ("tenant_id", "preview_file_id") REFERENCES "stored_file"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand written (spec 0009): Prisma's diff ignores these, so a rebuilt or squashed history must carry
-- them over. The presence test in packages/db (migration-guards.pg.test.ts) lists every name below.
-- ---------------------------------------------------------------------------

-- A preview is a copy of the version's background, so it never exists without one.
ALTER TABLE "layout_map" ADD CONSTRAINT "layout_map_preview_needs_background" CHECK ("preview_file_id" IS NULL OR "background_file_id" IS NOT NULL);

-- Replaces spec 0008's function (same trigger). New: a version's preview is set once, on any status
-- (prepare sets a draft's, the maps:previews backfill a published or archived one's), and never
-- changes after. It stays out of the content frozen once a version leaves draft for that reason.
CREATE OR REPLACE FUNCTION "layout_map_flow"() RETURNS trigger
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

  IF NEW."detection" IS DISTINCT FROM OLD."detection"
    AND NOT (OLD."status" = 'draft' AND OLD."detection" IS NULL) THEN
    RAISE EXCEPTION 'layout_map_flow: the detection report is written once, while the version is a draft (version %)', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF OLD."status" <> 'draft'
    AND (NEW."scale_ft_per_unit", NEW."scale_line", NEW."north_deg", NEW."labels", NEW."summary",
         NEW."expected_ranges", NEW."acknowledgements", NEW."plan_table", NEW."background_file_id",
         NEW."published_at", NEW."published_by")
      IS DISTINCT FROM (OLD."scale_ft_per_unit", OLD."scale_line", OLD."north_deg", OLD."labels", OLD."summary",
         OLD."expected_ranges", OLD."acknowledgements", OLD."plan_table", OLD."background_file_id",
         OLD."published_at", OLD."published_by") THEN
    RAISE EXCEPTION 'layout_map_flow: a % version never changes its content (version %)', OLD."status", OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NEW."preview_file_id" IS DISTINCT FROM OLD."preview_file_id" AND OLD."preview_file_id" IS NOT NULL THEN
    RAISE EXCEPTION 'layout_map_flow: a version''s preview is set once and never changes (version %)', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
