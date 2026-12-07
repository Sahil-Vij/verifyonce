import { randomBytes } from "node:crypto";
import type pg from "pg";
import { bootstrapRoles, createRolePools, dropSchemas, migrateAll } from "../src/platform/db.ts";
import { createPool } from "../src/platform/pool.ts";
import type { RoleId } from "../src/platform/roles.ts";

export const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

// Locally, database tests are skipped without a database. In CI that would hide them, so fail instead.
if (!DATABASE_URL && process.env.CI) {
  throw new Error("DATABASE_URL must be set in CI so the database tests run");
}
export const skipWithoutDb = DATABASE_URL
  ? false
  : "set DATABASE_URL or TEST_DATABASE_URL (run `docker compose up -d` and copy .env.example to .env)";

export type TestEnv = {
  admin: pg.Pool;
  pools: Record<RoleId, pg.Pool>;
  prefix: string;
  drop: () => Promise<void>;
};

/** A fresh set of participant schemas, with a random prefix, migrated and ready. Each test file gets its own. */
export async function createTestEnv(): Promise<TestEnv> {
  const prefix = `t${randomBytes(4).toString("hex")}_`;
  const admin = createPool(DATABASE_URL!);
  await bootstrapRoles(admin, prefix);
  await migrateAll(admin, prefix);
  const pools = createRolePools(DATABASE_URL!, prefix);
  return {
    admin,
    pools,
    prefix,
    drop: async () => {
      await Promise.all(Object.values(pools).map((p) => p.end()));
      await dropSchemas(admin, prefix);
      await admin.end();
    },
  };
}
