import type { Customer, Database, Transaction } from "@site-saathi/db";

/**
 * The one customer for a tenant and mobile (spec 0003). Two counters entering the same new mobile
 * at once get the same single row. A known mobile returns the existing customer and never
 * overwrites its name; the counter screen (#7) shows that name so staff can confirm the buyer.
 * Locks the customer row until commit (lock order: customer, then plot). The caller checks the
 * role (#4); an invalid mobile fails the `customer_mobile_india` CHECK.
 *
 * The row comes back from the statement itself, so it works through a site scoped client (spec
 * 0004) too, whose site customer filter would hide a customer with no booking on the site yet.
 */
export async function findOrCreateCustomer(
  tx: Database | Transaction,
  { tenantId, mobile, name, by }: { tenantId: string; mobile: string; name: string; by: string | null },
): Promise<{ customer: Customer; created: boolean }> {
  const [row] = await tx.$queryRaw<(Customer & { created: boolean })[]>`
    INSERT INTO customer (tenant_id, name, mobile, created_by, updated_by)
    VALUES (${tenantId}::uuid, ${name}, ${mobile}, ${by}, ${by})
    ON CONFLICT (tenant_id, mobile) WHERE deleted_at IS NULL
    DO UPDATE SET updated_at = customer.updated_at
    RETURNING id, tenant_id AS "tenantId", name, mobile, email, address, user_id AS "userId",
      created_at AS "createdAt", updated_at AS "updatedAt", created_by AS "createdBy",
      updated_by AS "updatedBy", deleted_at AS "deletedAt", deleted_by AS "deletedBy",
      (xmax = 0) AS created`;
  if (!row) throw new Error("findOrCreateCustomer: the insert returned no row");
  const { created, ...customer } = row;
  return { customer, created };
}

/** Why `linkCustomerAccount` refused; it throws inside the transaction, so nothing is written. */
export class CustomerLinkRefused extends Error {
  constructor(
    readonly reason: "account_linked_elsewhere" | "mobile_linked_elsewhere",
    message: string,
  ) {
    super(message);
    this.name = "CustomerLinkRefused";
  }
}

/**
 * `bun run add:customer` (spec 0005, AC-20): makes a signed up account a customer on a site, with
 * its customer row linked. A walk in buyer already on file by that mobile gets the account linked
 * and keeps their saved name. Running it again changes nothing. Refuses a mobile already linked to
 * another account, or an account already linked to another customer of the builder. Run it inside
 * an audited transaction.
 */
export async function linkCustomerAccount(
  tx: Transaction,
  {
    tenantId,
    siteId,
    userId,
    mobile,
    name,
  }: { tenantId: string; siteId: string; userId: string; mobile: string; name: string },
): Promise<{ created: boolean; linked: boolean; memberAdded: boolean; savedName: string }> {
  const alreadyLinked = await tx.customer.findFirst({
    where: { tenantId, userId },
    select: { id: true, mobile: true },
  });
  // Locks the customer row; a known mobile keeps its saved name.
  const { customer, created } = await findOrCreateCustomer(tx, { tenantId, mobile, name, by: null });
  if (alreadyLinked && alreadyLinked.id !== customer.id) {
    throw new CustomerLinkRefused(
      "account_linked_elsewhere",
      `The account is already linked to another customer of this builder (mobile ${alreadyLinked.mobile}).`,
    );
  }
  if (customer.userId && customer.userId !== userId) {
    throw new CustomerLinkRefused(
      "mobile_linked_elsewhere",
      `The mobile ${mobile} is already linked to another account.`,
    );
  }

  const linked = customer.userId === null;
  if (linked) {
    await tx.customer.update({ where: { id: customer.id }, data: { userId } });
  }
  const memberRows = await tx.$executeRaw`
    INSERT INTO site_member (tenant_id, site_id, user_id, role)
    VALUES (${tenantId}::uuid, ${siteId}::uuid, ${userId}, 'customer'::"SiteRole")
    ON CONFLICT (site_id, user_id, role) WHERE deleted_at IS NULL DO NOTHING`;

  return { created, linked, memberAdded: memberRows > 0, savedName: customer.name };
}
