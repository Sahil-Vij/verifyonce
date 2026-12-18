import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { skipWithoutDb } from "./db.ts";
import { flows } from "./flows.ts";
import { signUpPerson, startTestApp, type TestApp } from "./harness.ts";

describe("request status for orgs", { skip: skipWithoutDb }, () => {
  let app: TestApp;
  let f: ReturnType<typeof flows>;

  before(async () => {
    app = await startTestApp();
    f = flows(app);
  });
  after(async () => {
    await app?.close();
  });

  /** A housing request for income only, left unanswered. */
  async function pendingRequest() {
    const handle = `pending${Date.now() % 100000}${Math.floor(Math.random() * 100)}`;
    const token = await signUpPerson(app, handle);
    const created = await f.call(
      "POST",
      "/orgs/housing-scheme/api/requests",
      {
        personHandle: handle,
        purposeCode: "BENEFIT_ELIGIBILITY",
        items: [{ factType: "INCOME", fields: ["gross_annual_income"], required: true }],
        fetchType: "ONETIME",
        maxFetches: 1,
        durationDays: 30,
        dataLifeDays: 14,
      },
      await f.housingStaff(),
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    return { token, requestId: created.body.requestId as string };
  }

  const listed = async (requestId: string) => {
    const res = await f.call("GET", "/orgs/housing-scheme/api/requests", undefined, await f.housingStaff());
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.requests.find((r: { requestId: string }) => r.requestId === requestId);
  };

  test("an org reads the answer to its own request", async () => {
    const { requestId, consentId } = await f.approvedConsent();
    const res = await app.send("org_housing", "cm", "GET", `/consent-requests/${requestId}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body, { requestId, status: "APPROVED", consentId });
  });

  test("a pending request has no consent yet", async () => {
    const { requestId } = await pendingRequest();
    const res = await app.send("org_housing", "cm", "GET", `/consent-requests/${requestId}`);
    assert.deepEqual(res.body, { requestId, status: "PENDING", consentId: null });
  });

  test("only the org that asked can read a request", async () => {
    const { requestId } = await pendingRequest();
    const other = await app.send("org_quicklend", "cm", "GET", `/consent-requests/${requestId}`);
    assert.equal(other.status, 403);
    assert.equal(other.body.error, "not_your_request");
    assert.equal((await app.send("src_bank", "cm", "GET", `/consent-requests/${requestId}`)).status, 403);
    assert.equal((await app.send("org_housing", "cm", "GET", "/consent-requests/cr_missing")).status, 404);
  });

  test("the staff request list picks up an approval and keeps it", async () => {
    const { requestId, consentId } = await f.approvedConsent();
    const row = await listed(requestId);
    assert.equal(row.status, "APPROVED");
    assert.equal(row.consentId, consentId);
    const { rows } = await app.env.pools.org_housing.query("SELECT status, consent_id FROM requests WHERE request_id = $1", [requestId]);
    assert.deepEqual(rows[0], { status: "APPROVED", consent_id: consentId });
  });

  test("a rejected request shows as rejected, with no consent", async () => {
    const { token, requestId } = await pendingRequest();
    assert.equal((await listed(requestId)).status, "PENDING");
    const rejected = await f.call("POST", `/cm/api/requests/${requestId}/reject`, {}, token);
    assert.equal(rejected.status, 204);
    const row = await listed(requestId);
    assert.equal(row.status, "REJECTED");
    assert.equal(row.consentId, null);
  });
});
