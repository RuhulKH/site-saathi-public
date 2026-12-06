/**
 * Keys are relative: `{tenantId}/{siteId}/{kind}/{uuid}.{ext}`, with `_` standing in
 * for tenant and site until the data model (#3) and access control (#4) add them.
 * Keys are always generated on the server; a client never supplies a path.
 * The plan processor validates keys with the same pattern.
 */
export const FILE_KEY_PATTERN =
  /^(?:_|[A-Za-z0-9-]{1,64})\/(?:_|[A-Za-z0-9-]{1,64})\/[a-z][a-z0-9_]{0,31}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{1,8}$/;

export const PLACEHOLDER_SCOPE = "_";

export type FileKeyParts = {
  tenantId?: string;
  siteId?: string;
  kind: string;
  id: string;
  ext: string;
};

export function isValidFileKey(key: string) {
  return FILE_KEY_PATTERN.test(key);
}

export function assertValidFileKey(key: string) {
  if (!isValidFileKey(key)) {
    throw new Error("Invalid file key");
  }
}

export function buildFileKey({
  tenantId = PLACEHOLDER_SCOPE,
  siteId = PLACEHOLDER_SCOPE,
  kind,
  id,
  ext,
}: FileKeyParts) {
  const key = `${tenantId}/${siteId}/${kind}/${id}.${ext}`;
  assertValidFileKey(key);
  return key;
}
