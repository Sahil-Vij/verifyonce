import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import { verifyChain } from "../src/cm/audit.ts";
import { bootstrapRoles, dropSchemas } from "../src/platform/db.ts";
import { MIGRATIONS_DIR, migrate } from "../src/platform/migrate.ts";
import { createPool } from "../src/platform/pool.ts";
import { schemaName } from "../src/platform/roles.ts";
import { DATABASE_URL, skipWithoutDb } from "./db.ts";

describe("migration 011 on a log that already has entries", { skip: skipWithoutDb }, () => {
  const prefix = `t${randomBytes(4).toString("hex")}_`;
  const all = join(MIGRATIONS_DIR, "cm");
  let admin: pg.Pool;
  let cm: pg.Pool;
  let older: string;

  before(async () => {
    admin = createPool(DATABASE_URL!);
    await bootstrapRoles(admin, prefix);
    cm = new pg.Pool({ connectionString: DATABASE_URL!, max: 1, options: `-c search_path=${schemaName(prefix, "cm")}` });
    older = await mkdtemp(join(tmpdir(), "verifyonce-"));
    for (const name of await readdir(all)) if (name < "011") await cp(join(all, name), join(older, name));
  });
  after(async () => {
    await cm?.end();
    if (admin) await dropSchemas(admin, prefix);
    await admin?.end();
    if (older) await rm(older, { recursive: true });
  });

  test("old entries join the chain in order, and new ones follow on", async () => {
    await migrate(cm, older);
    const person = await cm.query("INSERT INTO people (handle, email, password_hash) VALUES ('early', 'early@example.com', 'x') RETURNING id");
    const add = (i: number) =>
      cm.query("INSERT INTO audit_log (person_id, actor, action, detail) VALUES ($1, 'person', 'CONSENT_REVOKED', $2)", [person.rows[0].id, { i }]);
    for (let i = 0; i < 3; i++) await add(i);

    const ran = await migrate(cm, all);
    assert.ok(ran.includes("011_audit_chain.sql"));
    const backfilled = await verifyChain(cm);
    const newest = async () => (await cm.query("SELECT encode(hash, 'hex') AS hash FROM audit_log ORDER BY id DESC LIMIT 1")).rows[0].hash;
    assert.deepEqual(backfilled, { ok: true, count: 3, head: await newest() });

    await add(3);
    assert.deepEqual(await verifyChain(cm), { ok: true, count: 4, head: await newest() });
  });
});
