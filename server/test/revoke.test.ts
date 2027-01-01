import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { sweepExpired, sweepOnRequest } from "../src/cm/expiry.ts";
import { skipWithoutDb } from "./db.ts";
import { flows } from "./flows.ts";
import { signUpPerson, startTestApp, type TestApp } from "./harness.ts";

describe("revoking and expiry", { skip: skipWithoutDb }, () => {
  let app: TestApp;
  let f: ReturnType<typeof flows>;

  const revoke = (consentId: string, token: string) => f.call("POST", `/cm/api/consents/${consentId}/revoke`, undefined, token);
  const list = async (state: string, token: string) => (await f.call("GET", `/cm/api/consents?state=${state}`, undefined, token)).body.consents;
  const openSession = (consentId: string) => app.send("org_housing", "cm", "POST", `/consents/${consentId}/fetch-sessions`);
  const grant = (sessionId: string) => app.send("src_income_tax", "cm", "POST", `/fetch-sessions/${sessionId}/grant`, { itemIndex: 0 });
  const actions = async (consentId: string) =>
    (await app.env.pools.cm.query("SELECT actor, action FROM audit_log WHERE consent_id = $1 AND action <> 'CONSENT_APPROVED' ORDER BY id", [consentId])).rows.map((r) => `${r.actor} ${r.action}`);
  const expire = (consentId: string) =>
    app.env.pools.cm.query("UPDATE consents SET consent_start = now() - interval '31 days', consent_expiry = now() - interval '1 day' WHERE id = $1", [consentId]);

  before(async () => {
    app = await startTestApp();
    f = flows(app);
  });
  after(async () => {
    await app?.close();
  });

  test("after a revoke the org can't open a session", async () => {
    const { consentId, token } = await f.approvedConsent({ maxFetches: 3 });
    const res = await revoke(consentId, token);
    assert.deepEqual(res, { status: 200, body: { status: "REVOKED" } });
    const session = await openSession(consentId);
    assert.equal(session.status, 409);
    assert.equal(session.body.error, "consent_revoked");
  });

  test("a revoke also stops a fetch that is already open", async () => {
    const { consentId, token } = await f.approvedConsent({ maxFetches: 3 });
    const { body } = await openSession(consentId);
    await revoke(consentId, token);
    const res = await grant(body.sessionId);
    assert.equal(res.status, 409);
    assert.equal(res.body.error, "consent_revoked");
  });

  test("a revoke waits for a grant being written", async () => {
    const { consentId, token } = await f.approvedConsent({ maxFetches: 3 });
    const client = await app.env.pools.cm.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT 1 FROM consents WHERE id = $1 FOR SHARE", [consentId]);
      let done = false;
      const revoking = revoke(consentId, token).then((r) => ((done = true), r));
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.equal(done, false);
      await client.query("COMMIT");
      assert.equal((await revoking).body.status, "REVOKED");
    } finally {
      client.release();
    }
  });

  test("revoke twice, even at once, writes one audit entry", async () => {
    const { consentId, token } = await f.approvedConsent({ maxFetches: 3 });
    const both = await Promise.all([revoke(consentId, token), revoke(consentId, token)]);
    assert.deepEqual(both.map((r) => r.body.status), ["REVOKED", "REVOKED"]);
    const { rows } = await app.env.pools.cm.query("SELECT revoked_at FROM consents WHERE id = $1", [consentId]);
    assert.equal((await revoke(consentId, token)).status, 200);
    const again = await app.env.pools.cm.query("SELECT revoked_at FROM consents WHERE id = $1", [consentId]);
    assert.deepEqual(again.rows, rows);
    assert.deepEqual(await actions(consentId), ["person CONSENT_REVOKED"]);
  });

  test("revoking an expired consent returns EXPIRED", async () => {
    const { consentId, token } = await f.approvedConsent({ maxFetches: 3 });
    await expire(consentId);
    assert.equal((await revoke(consentId, token)).body.status, "EXPIRED");
    assert.equal((await revoke(consentId, token)).body.status, "EXPIRED");
    assert.deepEqual(await actions(consentId), ["cm CONSENT_EXPIRED"]);
  });

  test("revoking a used-up consent returns EXHAUSTED", async () => {
    const { consentId, token } = await f.approvedConsent();
    await openSession(consentId);
    assert.equal((await revoke(consentId, token)).body.status, "EXHAUSTED");
    assert.deepEqual(await actions(consentId), []);
  });

  test("nobody else can revoke or see a person's consent", async () => {
    const { consentId } = await f.approvedConsent({ maxFetches: 3 });
    const stranger = await signUpPerson(app);
    assert.equal((await revoke(consentId, stranger)).status, 404);
    assert.deepEqual(await list("active", stranger), []);
    assert.equal((await f.call("POST", `/cm/api/consents/${consentId}/revoke`)).status, 401);
    assert.equal((await openSession(consentId)).status, 201);
  });

  test("the sweep marks overdue consents once and leaves the rest", async () => {
    const overdue = await f.approvedConsent({ maxFetches: 3 });
    const current = await f.approvedConsent({ maxFetches: 3 });
    await expire(overdue.consentId);
    assert.equal(await sweepExpired(app.env.pools.cm, new Date()), 1);
    assert.equal(await sweepExpired(app.env.pools.cm, new Date()), 0);
    const { rows } = await app.env.pools.cm.query("SELECT id, status FROM consents WHERE id = ANY($1)", [[overdue.consentId, current.consentId]]);
    assert.deepEqual(Object.fromEntries(rows.map((r) => [r.id, r.status])), { [overdue.consentId]: "EXPIRED", [current.consentId]: "ACTIVE" });
    assert.deepEqual(await actions(overdue.consentId), ["cm CONSENT_EXPIRED"]);
  });

  test("requests trigger the sweep at most once a minute", () => {
    let now = 0;
    let sweeps = 0;
    const pool = { connect: () => (sweeps++, new Promise(() => {})) } as unknown as import("pg").Pool;
    const middleware = sweepOnRequest(pool, () => now);
    let passed = 0;
    const hit = () => middleware({} as never, {} as never, () => passed++);
    hit();
    now = 59_999;
    hit();
    assert.equal(sweeps, 1);
    now = 60_000;
    hit();
    assert.equal(sweeps, 2);
    assert.equal(passed, 3);
  });

  test("lists active consents, then past ones with what was received", async () => {
    const { consentId, token, requestId } = await f.approvedConsent({ maxFetches: 3, bank: "declined" });
    const [active] = await list("active", token);
    assert.equal(active.id, consentId);
    assert.equal(active.requestId, requestId);
    assert.equal(active.status, "ACTIVE");
    assert.deepEqual(active.items.map((i: { factType: string }) => i.factType), ["INCOME", "ADDRESS"]);
    assert.deepEqual(active.declinedItems.map((i: { factType: string }) => i.factType), ["BANK_SUMMARY"]);
    assert.deepEqual([active.fetchCount, active.maxFetches, active.lastReceivedAt, active.deleteBy], [0, 3, null, null]);
    assert.deepEqual(await list("past", token), []);

    const { body } = await openSession(consentId);
    assert.equal((await grant(body.sessionId)).status, 200);
    await revoke(consentId, token);

    assert.deepEqual(await list("active", token), []);
    const [past] = await list("past", token);
    assert.equal(past.status, "REVOKED");
    assert.equal(past.fetchCount, 1);
    assert.ok(past.revokedAt);
    assert.equal(Date.parse(past.deleteBy) - Date.parse(past.lastReceivedAt), 14 * 86_400_000);
    assert.ok(!JSON.stringify(past).includes("linkRef"));
  });

  test("a consent past its date is listed as expired before any sweep", async () => {
    const { consentId, token } = await f.approvedConsent({ maxFetches: 3 });
    await expire(consentId);
    assert.deepEqual(await list("active", token), []);
    assert.equal((await list("past", token))[0].status, "EXPIRED");
    assert.equal((await f.call("GET", "/cm/api/consents?state=all", undefined, token)).status, 400);
  });
});
