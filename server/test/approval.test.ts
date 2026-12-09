import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { CompactSign, decodeJwt, decodeProtectedHeader } from "jose";
import { verifyArtefact } from "../src/platform/artefact.ts";
import { skipWithoutDb } from "./db.ts";
import { signUpPerson, startTestApp, type TestApp } from "./harness.ts";

const DAY = 86_400_000;

describe("approving a consent request", { skip: skipWithoutDb }, () => {
  let app: TestApp;
  let housingStaff: string;

  async function call(method: string, path: string, body?: unknown, token?: string) {
    const res = await fetch(`${app.url}${path}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  async function link(token: string, sourceId: string, externalId: string): Promise<string> {
    const start = await call("POST", "/cm/api/links/start", { sourceId, externalId }, token);
    const done = await call("POST", "/cm/api/links/confirm", { attemptId: start.body.attemptId, code: start.body.simulatedCode }, token);
    assert.equal(done.status, 201, JSON.stringify(done.body));
    return done.body.id;
  }

  let people = 0;
  /** A person with income and address linked (and the bank too when asked), plus a fresh housing request. */
  async function personWithRequest(opts: { bank?: boolean; address?: boolean } = {}) {
    const n = ++people;
    const handle = `appr${n}x${Date.now() % 1000}`;
    const token = await signUpPerson(app, handle);
    const links: Record<string, string> = {};
    links.income = await link(token, "src:income-tax", `FAKEP${1233 + n}F`);
    if (opts.address !== false) links.address = await link(token, "src:address-registry", `ADDR-${String(n).padStart(4, "0")}`);
    if (opts.bank) links.bank = await link(token, "src:bank", `ACCT-${90000000 + n}`);
    const created = await call(
      "POST",
      "/orgs/housing-scheme/api/requests",
      {
        personHandle: handle,
        purposeCode: "BENEFIT_ELIGIBILITY",
        items: [
          { factType: "INCOME", fields: ["assessment_year", "gross_annual_income"], required: true },
          { factType: "ADDRESS", fields: ["city", "state", "pincode"], required: true },
          { factType: "BANK_SUMMARY", fields: ["avg_monthly_balance_6m"], required: false },
        ],
        fetchType: "ONETIME",
        maxFetches: 1,
        durationDays: 30,
        dataLifeDays: 14,
      },
      housingStaff,
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    return { token, links, requestId: created.body.requestId as string };
  }

  const approve = (token: string, requestId: string, choices: unknown[] = []) =>
    call("POST", `/cm/api/requests/${requestId}/approve`, { choices }, token);

  before(async () => {
    app = await startTestApp();
    const login = await call("POST", "/orgs/housing-scheme/api/auth/login", { email: "staff@housing.example", password: "demo-password-1" });
    housingStaff = login.body.accessToken;
  });
  after(async () => {
    await app?.close();
  });

  test("approving creates an ACTIVE consent whose artefact verifies", async () => {
    const { token, requestId } = await personWithRequest();
    const res = await approve(token, requestId);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.match(res.body.consentId, /^c_[0-9a-z]{20,}$/);

    const read = await app.send("org_housing", "cm", "GET", `/consents/${res.body.consentId}`);
    assert.equal(read.status, 200);
    assert.equal(read.body.status, "ACTIVE");
    assert.deepEqual(decodeProtectedHeader(read.body.artefact), { alg: "EdDSA", kid: app.keys.cm.kid, typ: "vo-consent+jws" });

    const artefact = await verifyArtefact(read.body.artefact, app.directory);
    assert.equal(artefact.consentId, res.body.consentId);
    assert.equal(artefact.dataConsumer.id, "org:housing-scheme");
    assert.deepEqual(artefact.purpose, { code: "BENEFIT_ELIGIBILITY", text: "Check eligibility for a government scheme" });
    assert.equal(artefact.fetchType, "ONETIME");
    assert.equal(artefact.maxFetches, 1);
    assert.deepEqual(artefact.dataLife, { unit: "DAY", value: 14 });
    assert.equal(Date.parse(artefact.consentExpiry) - Date.parse(artefact.consentStart), 30 * DAY);
    // The bank isn't linked, so the optional bank item drops out on its own.
    assert.deepEqual(
      artefact.items.map((i) => [i.source, i.factType, i.fields, i.required]),
      [
        ["src:income-tax", "INCOME", ["assessment_year", "gross_annual_income"], true],
        ["src:address-registry", "ADDRESS", ["city", "state", "pincode"], true],
      ],
    );
    assert.deepEqual(artefact.declinedItems, [{ factType: "BANK_SUMMARY" }]);

    const linkRefs = await app.env.pools.cm.query("SELECT source_id, link_ref FROM links ORDER BY id");
    for (const item of artefact.items) {
      assert.ok(linkRefs.rows.some((l) => l.source_id === item.source && l.link_ref === item.linkRef), `${item.source} carries the person's linkRef`);
    }

    const detail = await call("GET", `/cm/api/requests/${requestId}`, undefined, token);
    assert.equal(detail.body.status, "APPROVED");
    assert.equal(detail.body.consentId, res.body.consentId);
  });

  test("unticked optional item is listed in declinedItems and absent from items", async () => {
    const { token, requestId } = await personWithRequest({ bank: true });
    const res = await approve(token, requestId, [{ itemIndex: 2, include: false }]);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const read = await app.send("org_housing", "cm", "GET", `/consents/${res.body.consentId}`);
    const artefact = decodeJwt(read.body.artefact) as { items: Array<{ factType: string }>; declinedItems: unknown[] };
    assert.deepEqual(artefact.items.map((i) => i.factType), ["INCOME", "ADDRESS"]);
    assert.deepEqual(artefact.declinedItems, [{ factType: "BANK_SUMMARY" }]);
  });

  test("a ticked optional item with a link is included", async () => {
    const { token, requestId } = await personWithRequest({ bank: true });
    const res = await approve(token, requestId);
    const read = await app.send("org_housing", "cm", "GET", `/consents/${res.body.consentId}`);
    const artefact = decodeJwt(read.body.artefact) as { items: Array<{ factType: string; source: string }>; declinedItems: unknown[] };
    assert.deepEqual(artefact.items.map((i) => [i.factType, i.source]), [
      ["INCOME", "src:income-tax"],
      ["ADDRESS", "src:address-registry"],
      ["BANK_SUMMARY", "src:bank"],
    ]);
    assert.deepEqual(artefact.declinedItems, []);
  });

  test("required item cannot be excluded", async () => {
    const { token, requestId } = await personWithRequest();
    const res = await approve(token, requestId, [{ itemIndex: 0, include: false }]);
    assert.equal(res.status, 400);
    assert.equal(res.body.error, "required_item_excluded");
    assert.equal((await call("GET", `/cm/api/requests/${requestId}`, undefined, token)).body.status, "PENDING");
  });

  test("a required item without a linked source blocks approval", async () => {
    const { token, requestId } = await personWithRequest({ address: false });
    const res = await approve(token, requestId);
    assert.equal(res.status, 400);
    assert.equal(res.body.error, "missing_link");
  });

  test("a link that isn't the person's, or is for another source, is refused", async () => {
    const other = await personWithRequest();
    const { token, requestId, links } = await personWithRequest();
    for (const linkId of [other.links.address, links.income, "nope"]) {
      const res = await approve(token, requestId, [{ itemIndex: 1, linkId, include: true }]);
      assert.equal(res.status, 400, linkId);
      assert.equal(res.body.error, "invalid_link");
    }
    for (const choices of [[{ itemIndex: 7, include: true }], [{ itemIndex: 0, include: "yes" }], "all"]) {
      assert.equal((await approve(token, requestId, choices as unknown[])).status, 400, JSON.stringify(choices));
    }
  });

  test("two approvals at once create one consent", async () => {
    const { token, requestId } = await personWithRequest();
    // Hold the request row so both approvals arrive while it's busy, and are let go together.
    const holder = await app.env.pools.cm.connect();
    await holder.query("BEGIN");
    await holder.query("SELECT 1 FROM consent_requests WHERE id = $1 FOR UPDATE", [requestId]);
    const both = Promise.all([approve(token, requestId), approve(token, requestId)]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await holder.query("ROLLBACK");
    holder.release();
    const results = await both;
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
    assert.equal(results.find((r) => r.status === 409)!.body.error, "request_not_pending");
    const { rows } = await app.env.pools.cm.query("SELECT count(*)::int AS n FROM consents WHERE request_id = $1", [requestId]);
    assert.equal(rows[0].n, 1);
  });

  test("rejecting closes the request", async () => {
    const { token, requestId } = await personWithRequest();
    assert.equal((await call("POST", `/cm/api/requests/${requestId}/reject`, undefined, token)).status, 204);
    assert.equal((await call("GET", `/cm/api/requests/${requestId}`, undefined, token)).body.status, "REJECTED");
    assert.equal((await approve(token, requestId)).status, 409);
    assert.equal((await call("POST", `/cm/api/requests/${requestId}/reject`, undefined, token)).status, 409);
  });

  test("only the requester can approve or reject", async () => {
    const { requestId } = await personWithRequest();
    const stranger = await signUpPerson(app, `stranger${Date.now() % 1000}`);
    assert.equal((await approve(stranger, requestId)).status, 404);
    assert.equal((await call("POST", `/cm/api/requests/${requestId}/reject`, undefined, stranger)).status, 404);
  });

  test("another org cannot read the consent", async () => {
    const { token, requestId } = await personWithRequest();
    const { body } = await approve(token, requestId);
    const lender = await app.send("org_quicklend", "cm", "GET", `/consents/${body.consentId}`);
    assert.equal(lender.status, 403);
    assert.equal((await app.send("org_housing", "cm", "GET", "/consents/c_missing")).status, 404);
    assert.equal((await app.send("src_bank", "cm", "GET", `/consents/${body.consentId}`)).status, 403);
  });

  test("artefact with a flipped byte fails verifyArtefact", async () => {
    const { token, requestId } = await personWithRequest();
    const { body } = await approve(token, requestId);
    const { artefact: jws } = (await app.send("org_housing", "cm", "GET", `/consents/${body.consentId}`)).body;
    await verifyArtefact(jws, app.directory);
    const [header, payload, signature] = jws.split(".");
    const bytes = Buffer.from(payload, "base64url");
    bytes[10] ^= 1;
    await assert.rejects(verifyArtefact(`${header}.${bytes.toString("base64url")}.${signature}`, app.directory));
    // Signed with the consent manager's key but not typed as a consent: refused.
    const untyped = await new CompactSign(Buffer.from(payload, "base64url"))
      .setProtectedHeader({ alg: "EdDSA", kid: app.keys.cm.kid, typ: "vo-request+jws" })
      .sign(app.keys.cm.privateKey);
    await assert.rejects(verifyArtefact(untyped, app.directory));
    // Same bytes signed by an org's key: refused.
    const byOrg = await new CompactSign(Buffer.from(payload, "base64url"))
      .setProtectedHeader({ alg: "EdDSA", kid: app.keys.cm.kid, typ: "vo-consent+jws" })
      .sign(app.keys.org_housing.privateKey);
    await assert.rejects(verifyArtefact(byOrg, app.directory));
  });
});
