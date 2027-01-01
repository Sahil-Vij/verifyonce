import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { decodeProtectedHeader } from "jose";
import { verifyGrant } from "../src/platform/grant.ts";
import { skipWithoutDb } from "./db.ts";
import { flows } from "./flows.ts";
import { startTestApp, type TestApp } from "./harness.ts";

describe("fetch sessions and grants", { skip: skipWithoutDb }, () => {
  let app: TestApp;
  let f: ReturnType<typeof flows>;

  const openSession = (consentId: string, from: "org_housing" | "org_quicklend" = "org_housing") =>
    app.send(from, "cm", "POST", `/consents/${consentId}/fetch-sessions`);
  const grant = (sessionId: string, itemIndex: number, from: "src_income_tax" | "src_address" | "src_bank" = "src_income_tax") =>
    app.send(from, "cm", "POST", `/fetch-sessions/${sessionId}/grant`, { itemIndex });

  before(async () => {
    app = await startTestApp();
    f = flows(app);
  });
  after(async () => {
    await app?.close();
  });

  test("opening a session counts a fetch and returns when it expires", async () => {
    const { consentId } = await f.approvedConsent({ maxFetches: 3 });
    const before = Date.now();
    const res = await openSession(consentId);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.match(res.body.sessionId, /^fs_[0-9a-z]{20,}$/);
    const expiresIn = Date.parse(res.body.expiresAt) - before;
    assert.ok(expiresIn > 4 * 60_000 && expiresIn <= 5 * 60_000 + 1000, `expires in ${expiresIn}ms`);
    const { rows } = await app.env.pools.cm.query("SELECT status, fetch_count FROM consents WHERE id = $1", [consentId]);
    assert.deepEqual(rows[0], { status: "ACTIVE", fetch_count: 1 });
  });

  test("two sessions at once on a one-time consent: exactly one opens", async () => {
    const { consentId } = await f.approvedConsent();
    const results = await Promise.all([openSession(consentId), openSession(consentId)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
    assert.equal(results.find((r) => r.status === 409)!.body.error, "consent_exhausted");
    const { rows } = await app.env.pools.cm.query("SELECT status, fetch_count FROM consents WHERE id = $1", [consentId]);
    assert.deepEqual(rows[0], { status: "EXHAUSTED", fetch_count: 1 });
  });

  test("an on-demand consent opens up to maxFetches sessions", async () => {
    const { consentId } = await f.approvedConsent({ maxFetches: 2 });
    assert.equal((await openSession(consentId)).status, 201);
    assert.equal((await openSession(consentId)).status, 201);
    const third = await openSession(consentId);
    assert.equal(third.status, 409);
    assert.equal(third.body.error, "consent_exhausted");
  });

  test("one-time consent with two items: both sources get a grant in one session", async () => {
    const { consentId } = await f.approvedConsent();
    const { body } = await openSession(consentId);

    const income = await grant(body.sessionId, 0, "src_income_tax");
    assert.equal(income.status, 200, JSON.stringify(income.body));
    // The consent is used up now, but a session already open still finishes its fetch.
    const address = await grant(body.sessionId, 1, "src_address");
    assert.equal(address.status, 200, JSON.stringify(address.body));

    assert.deepEqual(decodeProtectedHeader(income.body.grant), { alg: "EdDSA", kid: app.keys.cm.kid, typ: "vo-grant+jwt" });
    const claims = await verifyGrant(income.body.grant, app.directory, "src:income-tax");
    assert.equal(claims.sid, body.sessionId);
    assert.equal(claims.consentId, consentId);
    assert.equal(claims.itemIndex, 0);
    assert.equal(claims.source, "src:income-tax");
    assert.equal(claims.factType, "INCOME");
    assert.deepEqual(claims.fields, ["assessment_year", "gross_annual_income"]);
    assert.equal(claims.dataRange, null);
    const link = await app.env.pools.cm.query("SELECT link_ref FROM links WHERE source_id = 'src:income-tax' ORDER BY id DESC LIMIT 1");
    assert.equal(claims.linkRef, link.rows[0].link_ref);

    const audit = await app.env.pools.cm.query("SELECT actor, action, detail FROM audit_log WHERE consent_id = $1 AND action = 'FETCH_GRANTED' ORDER BY id", [consentId]);
    assert.deepEqual(audit.rows, [
      { actor: "src:income-tax", action: "FETCH_GRANTED", detail: { sessionId: body.sessionId, itemIndex: 0, factType: "INCOME", fields: ["assessment_year", "gross_annual_income"] } },
      { actor: "src:address-registry", action: "FETCH_GRANTED", detail: { sessionId: body.sessionId, itemIndex: 1, factType: "ADDRESS", fields: ["city", "state", "pincode"] } },
    ]);
  });

  test("revoke between session and grant stops the grant", async () => {
    const { consentId } = await f.approvedConsent();
    const { body } = await openSession(consentId);
    await app.env.pools.cm.query("UPDATE consents SET status = 'REVOKED', revoked_at = now() WHERE id = $1", [consentId]);
    const res = await grant(body.sessionId, 0);
    assert.equal(res.status, 409);
    assert.equal(res.body.error, "consent_revoked");
    const audit = await app.env.pools.cm.query("SELECT count(*)::int AS n FROM audit_log WHERE consent_id = $1 AND action = 'FETCH_GRANTED'", [consentId]);
    assert.equal(audit.rows[0].n, 0);
  });

  test("a revoked consent opens no session", async () => {
    const { consentId } = await f.approvedConsent({ maxFetches: 3 });
    await app.env.pools.cm.query("UPDATE consents SET status = 'REVOKED', revoked_at = now() WHERE id = $1", [consentId]);
    const res = await openSession(consentId);
    assert.equal(res.status, 409);
    assert.equal(res.body.error, "consent_revoked");
  });

  test("a source cannot get a grant for another source's item", async () => {
    const { consentId } = await f.approvedConsent();
    const { body } = await openSession(consentId);
    const res = await grant(body.sessionId, 1, "src_income_tax");
    assert.equal(res.status, 403);
    assert.equal(res.body.error, "not_your_item");
    // Nothing was granted, so the right source still gets item 1.
    assert.equal((await grant(body.sessionId, 1, "src_address")).status, 200);
  });

  test("only sources ask for grants, only orgs open sessions", async () => {
    const { consentId } = await f.approvedConsent();
    const asSource = await app.send("src_income_tax", "cm", "POST", `/consents/${consentId}/fetch-sessions`);
    assert.equal(asSource.status, 403);
    const { body } = await openSession(consentId);
    const asOrg = await app.send("org_housing", "cm", "POST", `/fetch-sessions/${body.sessionId}/grant`, { itemIndex: 0 });
    assert.equal(asOrg.status, 403);
  });

  test("another org cannot open a session on the consent", async () => {
    const { consentId } = await f.approvedConsent();
    const res = await openSession(consentId, "org_quicklend");
    assert.equal(res.status, 404);
    const { rows } = await app.env.pools.cm.query("SELECT fetch_count FROM consents WHERE id = $1", [consentId]);
    assert.equal(rows[0].fetch_count, 0);
  });

  test("same item twice in one session", async () => {
    const { consentId } = await f.approvedConsent();
    const { body } = await openSession(consentId);
    const results = await Promise.all([grant(body.sessionId, 0), grant(body.sessionId, 0)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    assert.equal(results.find((r) => r.status === 409)!.body.error, "already_granted");
  });

  test("bad item index and unknown session", async () => {
    const { consentId } = await f.approvedConsent();
    const { body } = await openSession(consentId);
    for (const itemIndex of [2, -1, 0.5, "0"]) {
      const res = await app.send("src_income_tax", "cm", "POST", `/fetch-sessions/${body.sessionId}/grant`, { itemIndex });
      assert.equal(res.status, 400, `itemIndex ${JSON.stringify(itemIndex)}`);
    }
    const missing = await grant("fs_nope", 0);
    assert.equal(missing.status, 404);
  });

  test("expired consent opens no session", async () => {
    const { consentId } = await f.approvedConsent({ maxFetches: 3 });
    // Moving the server clock 31 days would make the signed request itself stale, so age the consent instead.
    await app.env.pools.cm.query(
      "UPDATE consents SET consent_start = now() - interval '31 days', consent_expiry = now() - interval '1 day' WHERE id = $1",
      [consentId],
    );
    const res = await openSession(consentId);
    assert.equal(res.status, 409);
    assert.equal(res.body.error, "consent_expired");
  });

  test("a consent that hasn't started opens no session", async () => {
    const { consentId } = await f.approvedConsent({ maxFetches: 3 });
    await app.env.pools.cm.query("UPDATE consents SET consent_start = now() + interval '1 day' WHERE id = $1", [consentId]);
    const res = await openSession(consentId);
    assert.equal(res.status, 409);
    assert.equal(res.body.error, "consent_not_active");
  });

  test("an expired session gives no grant", async () => {
    const { consentId } = await f.approvedConsent();
    const { body } = await openSession(consentId);
    await app.env.pools.cm.query("UPDATE fetch_sessions SET expires_at = now() - interval '1 second' WHERE id = $1", [body.sessionId]);
    const res = await grant(body.sessionId, 0);
    assert.equal(res.status, 409);
    assert.equal(res.body.error, "session_expired");
  });

  test("grant expires after 60s and is only for its source", async () => {
    const { consentId } = await f.approvedConsent();
    const { body } = await openSession(consentId);
    const res = await grant(body.sessionId, 0);
    const issued = Date.now();
    await verifyGrant(res.body.grant, app.directory, "src:income-tax", new Date(issued + 55_000));
    await assert.rejects(verifyGrant(res.body.grant, app.directory, "src:income-tax", new Date(issued + 61_000)));
    await assert.rejects(verifyGrant(res.body.grant, app.directory, "src:address-registry"));
  });

  test("an artefact is not accepted as a grant", async () => {
    const { consentId } = await f.approvedConsent();
    const read = await app.send("org_housing", "cm", "GET", `/consents/${consentId}`);
    await assert.rejects(verifyGrant(read.body.artefact, app.directory, "src:income-tax"));
  });
});
