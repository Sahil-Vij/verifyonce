import { join } from "node:path";
import pg from "pg";
import { MIGRATIONS_DIR, migrate } from "./migrate.ts";
import { dbRole, ROLE_IDS, schemaName, type RoleId } from "./roles.ts";

/**
 * Creates each participant's Postgres role (if missing) and schema, and lets each role use only its
 * own schema. Tables made later by migrations inherit the grants through default privileges.
 * Runs as the admin connection, which owns every schema and table.
 */
export async function bootstrapRoles(admin: pg.Pool, prefix: string): Promise<void> {
  for (const roleId of ROLE_IDS) {
    const role = dbRole(roleId);
    const schema = schemaName(prefix, roleId);
    // CREATE ROLE has no IF NOT EXISTS. Two first runs at once can still race, so a duplicate is fine too.
    await admin.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN
          CREATE ROLE ${role} NOLOGIN;
        END IF;
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$`);
    // The admin has to be a member to SET ROLE to it. Granting again is harmless.
    await admin.query(`GRANT ${role} TO CURRENT_USER`);
    await admin.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
    await admin.query(`REVOKE ALL ON SCHEMA ${schema} FROM PUBLIC`);
    await admin.query(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`);
    await admin.query(
      `ALTER DEFAULT PRIVILEGES IN SCHEMA ${schema} GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${role}`,
    );
    await admin.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA ${schema} GRANT USAGE, SELECT ON SEQUENCES TO ${role}`);
  }
}

/** Runs each participant's migrations (migrations/<roleId>/) inside its own schema. */
export async function migrateAll(admin: pg.Pool, prefix: string): Promise<Record<RoleId, string[]>> {
  const ran = {} as Record<RoleId, string[]>;
  const url = connectionString(admin);
  for (const roleId of ROLE_IDS) {
    const pool = new pg.Pool({ connectionString: url, max: 1, options: `-c search_path=${schemaName(prefix, roleId)}` });
    try {
      ran[roleId] = await migrate(pool, join(MIGRATIONS_DIR, roleId));
    } finally {
      await pool.end();
    }
  }
  return ran;
}

/**
 * One pool per participant. Every connection switches to that participant's role and schema before
 * it is handed out, so a query can only touch its own data even if the code tries otherwise.
 */
export function createRolePools(url: string, prefix: string, max = 3): Record<RoleId, pg.Pool> {
  const pools = {} as Record<RoleId, pg.Pool>;
  for (const roleId of ROLE_IDS) {
    const pool = new pg.Pool({ connectionString: url, max });
    pool.on("connect", (client) => {
      // Queued before any query the caller sends on this client, so nothing runs as the admin.
      // If the switch fails, close the connection so the queued query fails instead of running as the admin.
      client.query(`SET ROLE ${dbRole(roleId)}; SET search_path = ${schemaName(prefix, roleId)}`).catch(() => {
        void client.end();
      });
    });
    pools[roleId] = pool;
  }
  return pools;
}

export async function dropSchemas(admin: pg.Pool, prefix: string): Promise<void> {
  if (!prefix) throw new Error("Refusing to drop the unprefixed (production) schemas");
  for (const roleId of ROLE_IDS) await admin.query(`DROP SCHEMA IF EXISTS ${schemaName(prefix, roleId)} CASCADE`);
}

function connectionString(pool: pg.Pool): string {
  const url = (pool.options as { connectionString?: string }).connectionString;
  if (!url) throw new Error("The admin pool must be created from a connection string");
  return url;
}
