import { customerOfCaller } from "../../access/customers";
import { commitOnlySuccess } from "../bookings/transaction";
import { insertConsent, isAlreadyConsented } from "./consent";
import { KYC_NOTICE_VERSION, noticeOf, type KycNotice } from "./notice";
import { personOfCustomer, type PersonKyc } from "./read";
import { ensureBuyerRecord, logKyc, requireOwnMode, type KycContext } from "./records";
import { KYC_CUSTOMER_ACTIONS_PER_HOUR } from "./save";
import type { ConsentMineInput } from "./schema";

export type ConsentMineResult =
  | { outcome: "consent_recorded"; kyc: PersonKyc }
  | {
      outcome: "already_consented" | "privacy_contact_missing" | "notice_outdated" | "rate_limited" | "no_customer";
    };

/**
 * `kyc.mine` (AC-15): a signed in customer's own masked KYC and status, and the consent notice. `kyc` is null when they
 * have no buyer record with this builder. #20 puts the customer's form on it.
 */
export async function mine(ctx: KycContext): Promise<{ kyc: PersonKyc | null; notice: KycNotice }> {
  requireOwnMode(ctx.access);
  const [customer, notice] = await Promise.all([customerOfCaller(ctx.resolver, ctx.access), noticeOf(ctx)]);
  logKyc(ctx, { action: "kyc.mine", outcome: customer ? "read" : "no_customer", person: "buyer" });
  return { kyc: customer ? await personOfCustomer(ctx, customer.id) : null, notice };
}

/**
 * `kyc.consentMine` (AC-8, AC-15): a customer gives their own consent (`self`), on their own buyer record, which it
 * creates when they have none. Counted against their 20 KYC writes an hour.
 */
export async function consentMine(ctx: KycContext, input: ConsentMineInput): Promise<ConsentMineResult> {
  requireOwnMode(ctx.access);
  const log = (outcome: string, recordId?: string) =>
    logKyc(ctx, { action: "kyc.consentMine", outcome, person: "buyer", recordId });
  if (!(await ctx.live.countKycAction(ctx.access.userId, KYC_CUSTOMER_ACTIONS_PER_HOUR))) {
    log("rate_limited");
    return { outcome: "rate_limited" };
  }
  if (input.noticeVersion !== KYC_NOTICE_VERSION) {
    log("notice_outdated");
    return { outcome: "notice_outdated" };
  }
  const customer = await customerOfCaller(ctx.resolver, ctx.access);
  if (!customer) {
    log("no_customer");
    return { outcome: "no_customer" };
  }
  let recordId: string | undefined;
  type Committed = { outcome: "consent_recorded" } | Exclude<ConsentMineResult, { kyc: PersonKyc }>;
  let committed: Committed;
  try {
    ({ result: committed } = await commitOnlySuccess<Committed>(ctx.db, async (tx, rollback) => {
      const { record } = await ensureBuyerRecord(tx, ctx, customer.id);
      recordId = record.id;
      const inserted = await insertConsent(tx, {
        tenantId: ctx.access.tenantId,
        recordId: record.id,
        method: "self",
        capturedBy: ctx.access.userId,
      });
      if (inserted !== "inserted") return rollback({ outcome: inserted });
      return { result: { outcome: "consent_recorded" }, changed: [] };
    }));
  } catch (error) {
    if (!isAlreadyConsented(error)) throw error;
    committed = { outcome: "already_consented" };
  }
  log(committed.outcome, recordId);
  if (committed.outcome !== "consent_recorded") return committed;
  return { outcome: "consent_recorded", kyc: await personOfCustomer(ctx, customer.id) };
}
