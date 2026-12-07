import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { migrateAll } from "../src/platform/db.ts";
import { ROLE_IDS, type RoleId } from "../src/platform/roles.ts";
import { createTestEnv, skipWithoutDb, type TestEnv } from "./db.ts";

describe("per-participant schemas", { skip: skipWithoutDb }, () => {
  let env: TestEnv;
  before(async () => {
    env = await createTestEnv();
  });
  after(async () => {
    await env?.drop();
  });

  test("each role can use its own schema", async () => {
    for (const roleId of ROLE_IDS) {
      await env.pools[roleId].query("INSERT INTO meta (key, value) VALUES ('owner', $1)", [roleId]);
      const { rows } = await env.pools[roleId].query("SELECT value FROM meta WHERE key = 'owner'");
      assert.equal(rows[0].value, roleId);
    }
  });

  test("a role cannot read another role's schema", async () => {
    const pairs: Array<[RoleId, RoleId]> = [
      ["cm", "src_bank"],
      ["src_bank", "cm"],
      ["src_income_tax", "src_address"],
      ["org_housing", "cm"],
      ["org_quicklend", "org_housing"],
      ["org_quicklend", "src_bank"],
    ];
    for (const [reader, owner] of pairs) {
      await assert.rejects(
        env.pools[reader].query(`SELECT * FROM ${env.prefix}${owner}.meta`),
        (err: { code?: string }) => err.code === "42501",
        `${reader} should not read ${owner}`,
      );
    }
  });

  test("a role cannot reach another schema by changing search_path", async () => {
    const client = await env.pools.org_housing.connect();
    try {
      await client.query(`SET search_path = ${env.prefix}cm`);
      await assert.rejects(client.query("SELECT * FROM meta"), (err: { code?: string }) => err.code === "42501" || err.code === "42P01");
    } finally {
      client.release(true);
    }
  });

  test("migrateAll is idempotent", async () => {
    const ran = await migrateAll(env.admin, env.prefix);
    for (const roleId of ROLE_IDS) assert.deepEqual(ran[roleId], []);
  });
});
