/**
 * The participants. Each one stands in for a separate company: it owns one Postgres schema, runs as
 * its own Postgres role that can only touch that schema, and talks to the others over HTTP.
 */
export const ROLE_IDS = ["cm", "src_income_tax", "src_address", "src_bank", "org_housing", "org_quicklend"] as const;

export type RoleId = (typeof ROLE_IDS)[number];

/** The Postgres role a participant's queries run as. Roles are cluster-wide, so they carry no test prefix. */
export function dbRole(roleId: RoleId): string {
  return `vo_${roleId}`;
}

/** Schema names get a prefix so each test file can have its own set; production uses no prefix. */
export function schemaName(prefix: string, roleId: RoleId): string {
  if (!/^[a-z0-9_]*$/.test(prefix)) throw new Error(`Schema prefix "${prefix}" may only use a-z, 0-9 and _`);
  return `${prefix}${roleId}`;
}
