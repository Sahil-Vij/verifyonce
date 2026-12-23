import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { decideHousing } from "../src/orgs/housing.ts";
import { skipWithoutDb } from "./db.ts";
import { flows } from "./flows.ts";
import { startTestApp, type TestApp } from "./harness.ts";

const income = (rupees: number) => ({ assessment_year: "2026-27", gross_annual_income: String(rupees * 100) });
const address = (state: string) => ({ city: "Pune", state, pincode: "411001" });

describe("housing scheme decision", () => {
  test("income ₹2,40,000 in Maharashtra is eligible", () => {
    assert.deepEqual(decideHousing({ INCOME: income(240_000), ADDRESS: address("Maharashtra") }), { outcome: "eligible", reasons: [] });
  });

  test("exactly ₹3,00,000 is still eligible", () => {
    assert.equal(decideHousing({ INCOME: income(300_000), ADDRESS: address("Maharashtra") }).outcome, "eligible");
  });

  test("one rupee over the limit is not eligible", () => {
    const d = decideHousing({ INCOME: { gross_annual_income: "30000100" }, ADDRESS: address("Maharashtra") });
    assert.deepEqual(d, { outcome: "not_eligible", reasons: ["Income above ₹3,00,000"] });
  });

  test("another state is not eligible", () => {
    assert.deepEqual(decideHousing({ INCOME: income(150_000), ADDRESS: address("Gujarat") }), {
      outcome: "not_eligible",
      reasons: ["Lives outside Maharashtra"],
    });
  });

  test("both rules failing gives both reasons", () => {
    assert.deepEqual(decideHousing({ INCOME: income(420_000), ADDRESS: address("Karnataka") }).reasons, [
      "Income above ₹3,00,000",
      "Lives outside Maharashtra",
    ]);
  });

  test("missing or unreadable data means no decision, never a guess", () => {
    assert.deepEqual(decideHousing({ INCOME: income(150_000) }), { outcome: "cannot_decide", reasons: ["Address not received"] });
    assert.deepEqual(decideHousing({ ADDRESS: address("Maharashtra") }), { outcome: "cannot_decide", reasons: ["Income not received"] });
    assert.equal(decideHousing({ INCOME: { gross_annual_income: "12.5" }, ADDRESS: address("Maharashtra") }).outcome, "cannot_decide");
  });
});

describe("housing staff view of a consent", { skip: skipWithoutDb }, () => {
  let app: TestApp;
  let f: ReturnType<typeof flows>;

  before(async () => {
    app = await startTestApp();
    f = flows(app);
  });
  after(async () => {
    await app?.close();
  });

  const view = async (consentId: string) =>
    f.call("GET", `/orgs/housing-scheme/api/consents/${consentId}`, undefined, await f.housingStaff());

  test("after a fetch, staff see what arrived and the decision", async () => {
    // Person 1 in the seed lives in Pune and earns ₹1,57,000.
    const { consentId } = await f.approvedConsent();
    assert.equal((await f.call("POST", `/orgs/housing-scheme/api/consents/${consentId}/fetch`, {}, await f.housingStaff())).status, 200);

    const res = await view(consentId);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.received.map((r: { factType: string }) => r.factType), ["INCOME", "ADDRESS"]);
    assert.equal(res.body.received[0].data.gross_annual_income, "15700000");
    assert.equal(res.body.received[1].data.state, "Maharashtra");
    assert.ok(res.body.received[0].deleteAfter > res.body.received[0].receivedAt);
    assert.deepEqual(res.body.decision, { outcome: "eligible", reasons: [] });
  });

  test("before a fetch there is nothing to show", async () => {
    const { consentId } = await f.approvedConsent();
    const res = await view(consentId);
    assert.equal(res.status, 404);
    assert.equal(res.body.error, "nothing_received");
  });

  test("needs a signed-in staff member", async () => {
    const res = await f.call("GET", "/orgs/housing-scheme/api/consents/c_anything");
    assert.equal(res.status, 401);
  });
});
