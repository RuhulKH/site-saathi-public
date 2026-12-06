-- CreateEnum
CREATE TYPE "KycRecordKind" AS ENUM ('buyer', 'co_applicant');

-- CreateEnum
CREATE TYPE "KycDocumentType" AS ENUM ('aadhaar_front', 'aadhaar_back', 'pan', 'form60', 'photo');

-- CreateEnum
CREATE TYPE "ConsentMethod" AS ENUM ('staff_attested', 'self');

-- CreateEnum
CREATE TYPE "Relation" AS ENUM ('spouse', 'father', 'mother', 'son', 'daughter', 'brother', 'sister', 'other');

-- AlterTable
ALTER TABLE "booking" ADD COLUMN     "parties_version" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "tenant" ADD COLUMN     "privacy_contact_email" TEXT,
ADD COLUMN     "privacy_contact_mobile" TEXT,
ADD COLUMN     "privacy_contact_name" TEXT;

-- CreateTable
CREATE TABLE "kyc_record" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "kind" "KycRecordKind" NOT NULL,
    "customer_id" UUID,
    "occupation" TEXT,
    "aadhaar_cipher" BYTEA,
    "aadhaar_last4" CHAR(4),
    "aadhaar_index" CHAR(64),
    "pan_cipher" BYTEA,
    "pan_last4" CHAR(4),
    "pan_index" CHAR(64),
    "no_pan_form60" BOOLEAN NOT NULL DEFAULT false,
    "verified_at" TIMESTAMPTZ(3),
    "verified_by" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,

    CONSTRAINT "kyc_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "kyc_data_key" (
    "kyc_record_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "wrapped_key" BYTEA NOT NULL,
    "kek_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rewrapped_at" TIMESTAMPTZ(3),

    CONSTRAINT "kyc_data_key_pkey" PRIMARY KEY ("kyc_record_id")
);

-- CreateTable
CREATE TABLE "kyc_document" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "kyc_record_id" UUID NOT NULL,
    "type" "KycDocumentType" NOT NULL,
    "stored_file_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,

    CONSTRAINT "kyc_document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "kyc_consent" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "kyc_record_id" UUID NOT NULL,
    "notice_version" TEXT NOT NULL,
    "method" "ConsentMethod" NOT NULL,
    "given_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "captured_by" TEXT NOT NULL,
    "withdrawn_at" TIMESTAMPTZ(3),
    "withdrawal_received_on" DATE,
    "withdrawn_by" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,

    CONSTRAINT "kyc_consent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "booking_co_applicant" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "kyc_record_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "mobile" TEXT NOT NULL,
    "email" TEXT,
    "address" TEXT,
    "relation" "Relation" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,
    "deleted_at" TIMESTAMPTZ(3),
    "deleted_by" TEXT,

    CONSTRAINT "booking_co_applicant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "booking_nominee" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "relation" "Relation" NOT NULL,
    "date_of_birth" DATE NOT NULL,
    "share_percent" INTEGER NOT NULL,
    "guardian_name" TEXT,
    "mobile" TEXT,
    "address" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,
    "updated_by" TEXT,
    "deleted_at" TIMESTAMPTZ(3),
    "deleted_by" TEXT,

    CONSTRAINT "booking_nominee_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "kyc_record_tenant_id_id_key" ON "kyc_record"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "kyc_record_customer_key" ON "kyc_record"("tenant_id", "customer_id") WHERE (customer_id IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "kyc_record_buyer_aadhaar_key" ON "kyc_record"("tenant_id", "aadhaar_index") WHERE ((kind = 'buyer'::"KycRecordKind") AND (aadhaar_index IS NOT NULL));

-- CreateIndex
CREATE UNIQUE INDEX "kyc_record_buyer_pan_key" ON "kyc_record"("tenant_id", "pan_index") WHERE ((kind = 'buyer'::"KycRecordKind") AND (pan_index IS NOT NULL));

-- CreateIndex
CREATE INDEX "kyc_data_key_kek_id_idx" ON "kyc_data_key"("kek_id");

-- CreateIndex
CREATE UNIQUE INDEX "kyc_data_key_tenant_id_kyc_record_id_key" ON "kyc_data_key"("tenant_id", "kyc_record_id");

-- CreateIndex
CREATE UNIQUE INDEX "kyc_document_tenant_id_id_key" ON "kyc_document"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "kyc_document_tenant_id_stored_file_id_key" ON "kyc_document"("tenant_id", "stored_file_id");

-- CreateIndex
CREATE UNIQUE INDEX "kyc_document_kyc_record_id_type_key" ON "kyc_document"("kyc_record_id", "type");

-- CreateIndex
CREATE INDEX "kyc_consent_kyc_record_id_given_at_idx" ON "kyc_consent"("kyc_record_id", "given_at");

-- CreateIndex
CREATE UNIQUE INDEX "kyc_consent_tenant_id_id_key" ON "kyc_consent"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "kyc_consent_active_key" ON "kyc_consent"("kyc_record_id") WHERE (withdrawn_at IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "booking_co_applicant_tenant_id_id_key" ON "booking_co_applicant"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "booking_co_applicant_kyc_record_key" ON "booking_co_applicant"("tenant_id", "kyc_record_id");

-- CreateIndex
CREATE UNIQUE INDEX "booking_co_applicant_live_key" ON "booking_co_applicant"("booking_id") WHERE (deleted_at IS NULL);

-- CreateIndex
CREATE INDEX "booking_nominee_booking_id_idx" ON "booking_nominee"("booking_id");

-- CreateIndex
CREATE UNIQUE INDEX "booking_nominee_tenant_id_id_key" ON "booking_nominee"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "kyc_record" ADD CONSTRAINT "kyc_record_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kyc_record" ADD CONSTRAINT "kyc_record_tenant_id_customer_id_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customer"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kyc_data_key" ADD CONSTRAINT "kyc_data_key_tenant_id_kyc_record_id_fkey" FOREIGN KEY ("tenant_id", "kyc_record_id") REFERENCES "kyc_record"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kyc_document" ADD CONSTRAINT "kyc_document_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kyc_document" ADD CONSTRAINT "kyc_document_tenant_id_kyc_record_id_fkey" FOREIGN KEY ("tenant_id", "kyc_record_id") REFERENCES "kyc_record"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kyc_document" ADD CONSTRAINT "kyc_document_tenant_id_stored_file_id_fkey" FOREIGN KEY ("tenant_id", "stored_file_id") REFERENCES "stored_file"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kyc_consent" ADD CONSTRAINT "kyc_consent_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kyc_consent" ADD CONSTRAINT "kyc_consent_tenant_id_kyc_record_id_fkey" FOREIGN KEY ("tenant_id", "kyc_record_id") REFERENCES "kyc_record"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_co_applicant" ADD CONSTRAINT "booking_co_applicant_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_co_applicant" ADD CONSTRAINT "booking_co_applicant_tenant_id_site_id_fkey" FOREIGN KEY ("tenant_id", "site_id") REFERENCES "site"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_co_applicant" ADD CONSTRAINT "booking_co_applicant_tenant_id_site_id_booking_id_fkey" FOREIGN KEY ("tenant_id", "site_id", "booking_id") REFERENCES "booking"("tenant_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_co_applicant" ADD CONSTRAINT "booking_co_applicant_tenant_id_kyc_record_id_fkey" FOREIGN KEY ("tenant_id", "kyc_record_id") REFERENCES "kyc_record"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_nominee" ADD CONSTRAINT "booking_nominee_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_nominee" ADD CONSTRAINT "booking_nominee_tenant_id_site_id_fkey" FOREIGN KEY ("tenant_id", "site_id") REFERENCES "site"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_nominee" ADD CONSTRAINT "booking_nominee_tenant_id_site_id_booking_id_fkey" FOREIGN KEY ("tenant_id", "site_id", "booking_id") REFERENCES "booking"("tenant_id", "site_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Hand written (spec 0017): Prisma's diff ignores these, so a rebuilt or squashed history must carry
-- them over. The presence test in packages/db (migration-guards.pg.test.ts) lists every name below.
-- ---------------------------------------------------------------------------

-- The builder's privacy contact (AC-9): an Indian mobile, and all three fields set or none.
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_privacy_contact_mobile" CHECK (
  "privacy_contact_mobile" IS NULL OR "privacy_contact_mobile" ~ '^[6-9][0-9]{9}$'
);
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_privacy_contact_complete" CHECK (
  ("privacy_contact_name" IS NULL) = ("privacy_contact_mobile" IS NULL)
  AND ("privacy_contact_mobile" IS NULL) = ("privacy_contact_email" IS NULL)
);

-- A person's KYC (AC-1, AC-4, AC-11). A buyer record names its customer and a co applicant's never does; each number
-- is a cipher, its last 4 characters, and its fingerprint together or not at all; PAN and Form 60 never both.
ALTER TABLE "kyc_record" ADD CONSTRAINT "kyc_record_buyer_link" CHECK (("kind" = 'buyer') = ("customer_id" IS NOT NULL));
ALTER TABLE "kyc_record" ADD CONSTRAINT "kyc_record_occupation" CHECK (
  "occupation" IS NULL OR char_length("occupation") BETWEEN 1 AND 100
);
ALTER TABLE "kyc_record" ADD CONSTRAINT "kyc_record_aadhaar_last4" CHECK ("aadhaar_last4" ~ '^[0-9]{4}$');
ALTER TABLE "kyc_record" ADD CONSTRAINT "kyc_record_aadhaar_index" CHECK ("aadhaar_index" ~ '^[0-9a-f]{64}$');
ALTER TABLE "kyc_record" ADD CONSTRAINT "kyc_record_pan_last4" CHECK ("pan_last4" ~ '^[0-9]{3}[A-Z]$');
ALTER TABLE "kyc_record" ADD CONSTRAINT "kyc_record_pan_index" CHECK ("pan_index" ~ '^[0-9a-f]{64}$');
ALTER TABLE "kyc_record" ADD CONSTRAINT "kyc_record_aadhaar_parts" CHECK (
  ("aadhaar_cipher" IS NULL) = ("aadhaar_last4" IS NULL) AND ("aadhaar_last4" IS NULL) = ("aadhaar_index" IS NULL)
);
ALTER TABLE "kyc_record" ADD CONSTRAINT "kyc_record_pan_parts" CHECK (
  ("pan_cipher" IS NULL) = ("pan_last4" IS NULL) AND ("pan_last4" IS NULL) = ("pan_index" IS NULL)
);
ALTER TABLE "kyc_record" ADD CONSTRAINT "kyc_record_pan_or_form60" CHECK (NOT ("pan_cipher" IS NOT NULL AND "no_pan_form60"));
ALTER TABLE "kyc_record" ADD CONSTRAINT "kyc_record_verified_pair" CHECK (("verified_at" IS NULL) = ("verified_by" IS NULL));
ALTER TABLE "kyc_record" ADD CONSTRAINT "kyc_record_version_not_negative" CHECK ("version" >= 0);

-- A wrapped data key names the master key that wrapped it, by an id the keyring parser accepts.
ALTER TABLE "kyc_data_key" ADD CONSTRAINT "kyc_data_key_kek_id" CHECK ("kek_id" ~ '^[a-z0-9]{1,16}$');

-- Consent (AC-8): a numeric notice version, and the three withdrawal fields together.
ALTER TABLE "kyc_consent" ADD CONSTRAINT "kyc_consent_notice_version" CHECK ("notice_version" ~ '^[0-9]{1,4}$');
ALTER TABLE "kyc_consent" ADD CONSTRAINT "kyc_consent_withdrawal_fields" CHECK (
  ("withdrawn_at" IS NULL) = ("withdrawal_received_on" IS NULL)
  AND ("withdrawal_received_on" IS NULL) = ("withdrawn_by" IS NULL)
);

-- A consent row is never deleted, and only its withdrawal fields change, once, from empty (the stamps may move too).
CREATE FUNCTION "kyc_consent_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'kyc_consent_immutable: consent rows are never deleted'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD."withdrawn_at" IS NOT NULL OR NEW."withdrawn_at" IS NULL
    OR (NEW."id", NEW."tenant_id", NEW."kyc_record_id", NEW."notice_version", NEW."method", NEW."given_at",
        NEW."captured_by", NEW."created_at", NEW."created_by")
       IS DISTINCT FROM
       (OLD."id", OLD."tenant_id", OLD."kyc_record_id", OLD."notice_version", OLD."method", OLD."given_at",
        OLD."captured_by", OLD."created_at", OLD."created_by") THEN
    RAISE EXCEPTION 'kyc_consent_immutable: only a first withdrawal may change consent %', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "kyc_consent_immutable"
BEFORE UPDATE OR DELETE ON "kyc_consent"
FOR EACH ROW
EXECUTE FUNCTION "kyc_consent_immutable"();

-- A co applicant (AC-12): a name, an Indian mobile, and a KYC record of kind co_applicant, never a buyer's.
ALTER TABLE "booking_co_applicant" ADD CONSTRAINT "booking_co_applicant_name" CHECK (
  btrim("name") <> '' AND char_length("name") <= 120
);
ALTER TABLE "booking_co_applicant" ADD CONSTRAINT "booking_co_applicant_mobile" CHECK ("mobile" ~ '^[6-9][0-9]{9}$');

CREATE FUNCTION "booking_co_applicant_record_kind"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "kyc_record"
    WHERE "tenant_id" = NEW."tenant_id" AND "id" = NEW."kyc_record_id" AND "kind" = 'co_applicant'
  ) THEN
    RAISE EXCEPTION 'booking_co_applicant_record_kind: KYC record % is not a co applicant record', NEW."kyc_record_id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "booking_co_applicant_record_kind"
BEFORE INSERT OR UPDATE ON "booking_co_applicant"
FOR EACH ROW
EXECUTE FUNCTION "booking_co_applicant_record_kind"();

-- A nominee (AC-13): a position 1 to 4 for display order, a whole percent share, a name, and an optional Indian mobile.
ALTER TABLE "booking_nominee" ADD CONSTRAINT "booking_nominee_position" CHECK ("position" BETWEEN 1 AND 4);
ALTER TABLE "booking_nominee" ADD CONSTRAINT "booking_nominee_share" CHECK ("share_percent" BETWEEN 1 AND 100);
ALTER TABLE "booking_nominee" ADD CONSTRAINT "booking_nominee_name" CHECK (
  btrim("name") <> '' AND char_length("name") <= 120
);
ALTER TABLE "booking_nominee" ADD CONSTRAINT "booking_nominee_mobile" CHECK (
  "mobile" IS NULL OR "mobile" ~ '^[6-9][0-9]{9}$'
);

-- At commit, a booking's live nominees are at most 4 and, when there are any, their shares add up to exactly 100.
-- Checked at commit, so reordering and swapping rows works in any statement order.
CREATE FUNCTION "booking_nominee_totals"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  live_count integer;
  total integer;
BEGIN
  SELECT count(*), coalesce(sum("share_percent"), 0) INTO live_count, total FROM "booking_nominee"
  WHERE "booking_id" = NEW."booking_id" AND "deleted_at" IS NULL;
  IF live_count > 4 THEN
    RAISE EXCEPTION 'booking_nominee_totals: booking % would have % live nominees', NEW."booking_id", live_count
      USING ERRCODE = 'check_violation';
  END IF;
  IF live_count > 0 AND total <> 100 THEN
    RAISE EXCEPTION 'booking_nominee_totals: the nominee shares of booking % add up to %, not 100', NEW."booking_id", total
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "booking_nominee_totals"
AFTER INSERT OR UPDATE ON "booking_nominee"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "booking_nominee_totals"();

-- A KYC photo row is deleted when PAN and Form 60 switch (spec 0003's hard delete class, like stored_file). Grants
-- are per table; kyc_data_key gets DELETE only with erasure (#42).
GRANT DELETE ON "kyc_document" TO site_saathi_app;

-- The audit trail (spec 0006). kyc_record records only the columns listed: the ciphers and ids, never the last 4
-- characters or the fingerprints (AC-17); a number change still shows as a changed cipher. kyc_data_key is not
-- audited, so deleting it erases a person's numbers and photos everywhere, their audit entries included.
CREATE TRIGGER "kyc_record_audit" AFTER INSERT OR UPDATE OR DELETE ON "kyc_record" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"(
  'id', 'tenant_id', 'kind', 'customer_id', 'occupation', 'aadhaar_cipher', 'pan_cipher', 'no_pan_form60', 'verified_at',
  'verified_by', 'version', 'created_at', 'updated_at', 'created_by', 'updated_by'
);
CREATE TRIGGER "kyc_record_stamp_actor" BEFORE INSERT OR UPDATE ON "kyc_record" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();
CREATE TRIGGER "kyc_document_audit" AFTER INSERT OR UPDATE OR DELETE ON "kyc_document" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "kyc_document_stamp_actor" BEFORE INSERT OR UPDATE ON "kyc_document" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();
CREATE TRIGGER "kyc_consent_audit" AFTER INSERT OR UPDATE OR DELETE ON "kyc_consent" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "kyc_consent_stamp_actor" BEFORE INSERT OR UPDATE ON "kyc_consent" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();
CREATE TRIGGER "booking_co_applicant_audit" AFTER INSERT OR UPDATE OR DELETE ON "booking_co_applicant" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "booking_co_applicant_stamp_actor" BEFORE INSERT OR UPDATE ON "booking_co_applicant" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();
CREATE TRIGGER "booking_nominee_audit" AFTER INSERT OR UPDATE OR DELETE ON "booking_nominee" FOR EACH ROW EXECUTE FUNCTION "audit_row_change"();
CREATE TRIGGER "booking_nominee_stamp_actor" BEFORE INSERT OR UPDATE ON "booking_nominee" FOR EACH ROW EXECUTE FUNCTION "stamp_actor"();
