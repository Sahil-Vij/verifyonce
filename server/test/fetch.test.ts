import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { skipWithoutDb } from "./db.ts";
import { flows } from "./flows.ts";
import { startTestApp, type TestApp } from "./harness.ts";

const DAY = 86_400_000;

describe("org fetch", { skip: skipWithoutDb }, () => {
  let app: TestApp;
  let f: ReturnType<typeof flows>;

  before(async () => {
    app = await startTestApp();
    f = flows(app);
  });
  after(async () => {
    await app?.close();
  });

  const fetchAs = async (consentId: string) =>
    f.call("POST", `/orgs/housing-scheme/api/consents/${consentId}/fetch`, {}, await f.housingStaff());

  async function stored(consentId: string) {
    const { rows } = await app.env.pools.org_housing.query("SELECT * FROM received WHERE consent_id = $1 ORDER BY item_index", [consentId]);
    return rows;
  }

  test("one fetch brings back every approved item and stores only the approved fields", async () => {
    const { consentId } = await f.approvedConsent({ bank: "declined" });
    const res = await fetchAs(consentId);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.received, ["INCOME", "ADDRESS"]);
    assert.deepEqual(res.body.failed, []);
    assert.deepEqual(res.body.declined, ["BANK_SUMMARY"]);

    const rows = await stored(consentId);
    assert.deepEqual(rows.map((r) => [r.source_id, r.fact_type]), [["src:income-tax", "INCOME"], ["src:address-registry", "ADDRESS"]]);
    assert.deepEqual(Object.keys(rows[0].data).sort(), ["assessment_year", "gross_annual_income"]);
    assert.deepEqual(Object.keys(rows[1].data).sort(), ["city", "pincode", "state"]);
    // dataLifeDays is 14 in these consents.
    for (const r of rows) assert.equal(r.delete_after.getTime() - r.received_at.getTime(), 14 * DAY);
  });

  test("the reply to staff carries no values", async () => {
    const { consentId } = await f.approvedConsent();
    const res = await fetchAs(consentId);
    const reply = JSON.stringify(res.body);
    for (const row of await stored(consentId)) {
      for (const value of Object.values(row.data)) assert.ok(!reply.includes(String(value)), `reply contains ${value}`);
    }
  });

  test("a one-time consent can't be fetched twice", async () => {
    const { consentId } = await f.approvedConsent();
    assert.equal((await fetchAs(consentId)).status, 200);
    const again = await fetchAs(consentId);
    assert.equal(again.status, 409);
    assert.equal(again.body.error, "consent_exhausted");
    assert.equal((await stored(consentId)).length, 2);
  });

  test("one source refusing doesn't lose what the others sent", async () => {
    const { consentId } = await f.approvedConsent();
    await app.env.pools.src_income_tax.query("UPDATE links SET revoked_at = now()");
    const res = await fetchAs(consentId);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.received, ["ADDRESS"]);
    assert.deepEqual(res.body.failed, [{ factType: "INCOME", error: "link_revoked" }]);
    assert.deepEqual((await stored(consentId)).map((r) => r.fact_type), ["ADDRESS"]);
  });

  test("another org's staff can't fetch housing's consent", async () => {
    const { consentId } = await f.approvedConsent();
    const login = await f.call("POST", "/orgs/quicklend/api/auth/login", { email: "staff@quicklend.example", password: "demo-password-1" });
    const res = await f.call("POST", `/orgs/quicklend/api/consents/${consentId}/fetch`, {}, login.body.accessToken);
    assert.equal(res.status, 403);
    assert.equal(res.body.error, "not_your_consent");
    // And trying didn't use up housing's one fetch.
    assert.equal((await fetchAs(consentId)).status, 200);
  });

  test("needs a staff sign-in, and an unknown consent is a 404", async () => {
    assert.equal((await f.call("POST", "/orgs/housing-scheme/api/consents/c_nope/fetch", {})).status, 401);
    assert.equal((await fetchAs("c_nope")).status, 404);
  });
});
