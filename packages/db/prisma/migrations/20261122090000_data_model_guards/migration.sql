-- Review of 2026-11-22 (spec 0003): the booking's sale terms and the payment status rules move from
-- convention into the database. No table or column changes, so Prisma's diff stays empty.

-- A booking's sale terms never change once it exists (spec 0003 key invariants): its plot, its buyer,
-- the number on its papers, the price it was sold at, and the booking it replaced. A transfer or swap
-- (#39) makes a new booking that points back through previous_booking_id. The status, milestone dates,
-- broker, and stamps still move. Bookings are stateful, so they are never deleted either. A later column
-- that fixes the sale terms (#11's price_list_id) joins the frozen list with CREATE OR REPLACE.
CREATE FUNCTION "booking_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  frozen CONSTANT text[] := ARRAY[
    'tenant_id', 'site_id', 'plot_id', 'customer_id', 'number', 'booked_at', 'previous_booking_id',
    'total_paise', 'list_price_paise', 'discount_paise', 'price_snapshot'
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

-- Named to sort before booking_stamp_actor, so the actor stamp still runs last (spec 0006, AC-6).
CREATE TRIGGER "booking_immutable"
BEFORE UPDATE OR DELETE ON "booking"
FOR EACH ROW
EXECUTE FUNCTION "booking_immutable"();

-- Cash never changes state (spec 0003 state transitions): it is cleared from the moment it is counted.
ALTER TABLE "payment" ADD CONSTRAINT "payment_cash_cleared" CHECK ("mode" <> 'cash' OR "status" = 'cleared');

-- The ledger is never deleted or edited: only status, updated_at, and updated_by may change, and the
-- status only from pending to cleared or bounced (future cheques). Compares whole rows, so columns
-- added later are covered too.
CREATE OR REPLACE FUNCTION "payment_immutable"() RETURNS trigger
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
  IF NEW."status" IS DISTINCT FROM OLD."status"
    AND NOT (OLD."status" = 'pending' AND NEW."status" IN ('cleared', 'bounced')) THEN
    RAISE EXCEPTION 'payment_immutable: a payment status moves only from pending to cleared or bounced (% to % refused)', OLD."status", NEW."status"
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
