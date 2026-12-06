import type { AccessResolver } from "./resolver";

/**
 * Display names of users, by id. User is a global model (spec 0004), so it is read here through the
 * unscoped client and never through the scoped one; only names leave, for the history's actors.
 */
export async function userNames(resolver: AccessResolver, ids: readonly string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const users = await resolver.unscopedDb.user.findMany({
    where: { id: { in: unique } },
    select: { id: true, name: true },
  });
  return new Map(users.map((user) => [user.id, user.name]));
}
