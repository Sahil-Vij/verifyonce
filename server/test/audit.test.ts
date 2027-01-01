import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, test } from "node:test";
import express from "express";
import type pg from "pg";
import { createAuditRouter, verifyChain, writeAudit } from "../src/cm/audit.ts";
import { inTransaction } from "../src/cm/transaction.ts";
import { skipWithoutDb } from "./db.ts";
import { signUpPerson, startTestApp, type TestApp } from "./harness.ts";

describe("audit log", { skip: skipWithoutDb }, () => {
  let app: TestApp;
  let personId: bigint;

  const write = (detail: Record<string, unknown> = {}) =>
    inTransaction(app.env.pools.cm, (client) => writeAudit(client, { personId, actor: "person", action: "CONSENT_REVOKED", detail }));
  const ids = async (): Promise<bigint[]> => (await app.env.pools.cm.query("SELECT id FROM audit_log ORDER BY id")).rows.map((r) => r.id);

  /** Someone with full database access who switches the protection off, makes a change and switches it back on. */
  const tamper = (sql: string, params: unknown[] = []) =>
    inTransaction(app.env.admin, async (client) => {
      const table = `${app.env.prefix}cm.audit_log`;
      await client.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
      await client.query(sql.replace("audit_log", table), params);
      await client.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
    });

  before(async () => {
    app = await startTestApp();
    await signUpPerson(app);
    personId = (await app.env.pools.cm.query("SELECT id FROM people")).rows[0].id;
  });
  beforeEach(async () => {
    await tamper("DELETE FROM audit_log");
  });
  after(async () => {
    await app?.close();
  });

  test("an empty log and an untouched log both check out", async () => {
    assert.deepEqual(await verifyChain(app.env.pools.cm), { ok: true, count: 0, head: null });
    await write();
    await write({ b: 1, a: { fields: ["city"] } });
    const result = await verifyChain(app.env.pools.cm);
    assert.ok(result.ok);
    assert.equal(result.count, 2);
    assert.match(result.head!, /^[0-9a-f]{64}$/);
  });

  test("the app can't change or remove an entry", async () => {
    await write();
    for (const sql of ["UPDATE audit_log SET actor = 'cm'", "DELETE FROM audit_log", "TRUNCATE audit_log"]) {
      await assert.rejects(app.env.pools.cm.query(sql), { code: "42501" }, sql);
    }
  });

  test("the admin can't do it by accident either", async () => {
    await write();
    const table = `${app.env.prefix}cm.audit_log`;
    for (const sql of [`UPDATE ${table} SET actor = 'cm'`, `DELETE FROM ${table}`, `TRUNCATE ${table}`]) {
      await assert.rejects(app.env.admin.query(sql), /append-only/, sql);
    }
  });

  test("an edited entry is found", async () => {
    for (const change of ["actor = 'cm'", "at = at + interval '1 microsecond'", `detail = '{"i":9}'`]) {
      await tamper("DELETE FROM audit_log");
      for (let i = 0; i < 4; i++) await write({ i });
      const second = (await ids())[1]!;
      await tamper(`UPDATE audit_log SET ${change} WHERE id = $1`, [second]);
      assert.deepEqual(await verifyChain(app.env.pools.cm), { ok: false, brokenAt: second }, change);
    }
  });

  test("a removed entry is found at the one after it", async () => {
    for (let i = 0; i < 4; i++) await write({ i });
    const [first, second, third] = await ids();
    await tamper("DELETE FROM audit_log WHERE id = $1", [second]);
    assert.deepEqual(await verifyChain(app.env.pools.cm), { ok: false, brokenAt: third });
    await tamper("DELETE FROM audit_log WHERE id = $1", [first]);
    assert.deepEqual(await verifyChain(app.env.pools.cm), { ok: false, brokenAt: third });
  });

  test("entries written at once still make one chain", async () => {
    await Promise.all(Array.from({ length: 20 }, (_, i) => write({ i })));
    const result = await verifyChain(app.env.pools.cm);
    assert.ok(result.ok);
    assert.equal(result.count, 20);
  });

  test("an entry that is rolled back leaves no gap in the chain", async () => {
    await write();
    await assert.rejects(
      inTransaction(app.env.pools.cm, async (client) => {
        await writeAudit(client, { personId, actor: "person", action: "CONSENT_REVOKED", detail: {} });
        throw new Error("no");
      }),
      /no/,
    );
    await write();
    assert.equal((await verifyChain(app.env.pools.cm)).ok, true);
  });

  test("the check doesn't depend on the session's time zone or on plain ASCII", async () => {
    await write({ city: "Pune — ₹" });
    const client = await app.env.pools.cm.connect();
    try {
      await client.query("BEGIN; SET LOCAL timezone = 'Asia/Kolkata'");
      assert.equal((await verifyChain(client)).ok, true);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });

  test("anyone can ask whether the log is intact, and the answer is kept for 10 seconds", async () => {
    const check = async () => (await fetch(`${app.url}/cm/audit/verify`)).json();
    const start = Date.now();
    try {
      app.clock.now = start;
      await write();
      const good = await check();
      assert.deepEqual({ ...good, head: null }, { ok: true, count: 1, head: null });
      const [id] = await ids();
      await tamper("UPDATE audit_log SET action = 'CONSENT_EXPIRED' WHERE id = $1", [id]);
      app.clock.now = start + 9_999;
      assert.deepEqual(await check(), good);
      app.clock.now = start + 10_000;
      assert.deepEqual(await check(), { ok: false, brokenAt: String(id) });
    } finally {
      app.clock.now = null;
    }
  });

  test("a check that fails isn't kept", async () => {
    let calls = 0;
    const pool = {
      query: async () => {
        if (++calls === 1) throw new Error("database is down");
        return { rows: [{ count: 0n, head: null, broken_at: null }] };
      },
    } as unknown as pg.Pool;
    const server = express()
      .use(createAuditRouter(pool, Date.now))
      .use(((_err, _req, res, _next) => void res.status(500).end()) as express.ErrorRequestHandler)
      .listen(0);
    try {
      await once(server, "listening");
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/audit/verify`;
      const statuses = [(await fetch(url)).status, (await fetch(url)).status, (await fetch(url)).status];
      assert.deepEqual(statuses, [500, 200, 200]);
      assert.equal(calls, 2);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });
});
