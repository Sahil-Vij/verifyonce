import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { decideLoan } from "../src/orgs/quicklend.ts";
import { skipWithoutDb } from "./db.ts";
import { flows } from "./flows.ts";
import { startTestApp, type TestApp } from "./harness.ts";

const income = (rupees: number) => ({ gross_annual_income: String(rupees * 100) });
const balance = (rupees: number) => ({ avg_monthly_balance_6m: String(rupees * 100) });

describe("loan decision", () => {
  test("a good income and balance is approved", () => {
    const d = decideLoan({ INCOME: income(420_000), BANK_SUMMARY: balance(42_836) });
    assert.equal(d.outcome, "approve");
    assert.deepEqual(d.reasons, []);
    // ₹9,168 a month out of ₹35,000.
    assert.equal(d.loan.emi, "916800");
    assert.equal(d.loan.dti, 0.262);
  });

  test("40% of income is the last approval, just over it is referred", () => {
    // 916800 paise x 12 / 0.4 = 27504000 paise a year.
    const at = decideLoan({ INCOME: { gross_annual_income: "27504000" }, BANK_SUMMARY: balance(20_000) });
    const over = decideLoan({ INCOME: { gross_annual_income: "27503999" }, BANK_SUMMARY: balance(20_000) });
    assert.equal(at.outcome, "approve");
    assert.equal(over.outcome, "refer");
  });

  test("60% of income is still referred, just over it is declined", () => {
    const at = decideLoan({ INCOME: { gross_annual_income: "18336000" }, BANK_SUMMARY: balance(20_000) });
    const over = decideLoan({ INCOME: { gross_annual_income: "18335999" }, BANK_SUMMARY: balance(20_000) });
    assert.equal(at.outcome, "refer");
    assert.equal(over.outcome, "decline");
  });

  test("an average balance of exactly ₹10,000 is enough, less is referred", () => {
    assert.equal(decideLoan({ INCOME: income(420_000), BANK_SUMMARY: balance(10_000) }).outcome, "approve");
    const low = decideLoan({ INCOME: income(420_000), BANK_SUMMARY: { avg_monthly_balance_6m: "999999" } });
    assert.equal(low.outcome, "refer");
    assert.deepEqual(low.reasons, ["Average balance below ₹10,000"]);
  });

  test("an overdrawn account is a low balance, not an unreadable one", () => {
    assert.deepEqual(decideLoan({ INCOME: income(420_000), BANK_SUMMARY: balance(-500) }).reasons, ["Average balance below ₹10,000"]);
  });

  test("declined bank summary gives refer with reason Balance not shared", () => {
    const d = decideLoan({ INCOME: income(420_000) }, ["BANK_SUMMARY"]);
    assert.equal(d.outcome, "refer");
    assert.deepEqual(d.reasons, ["Balance not shared"]);
  });

  test("a balance that didn't arrive is not blamed on the person", () => {
    assert.deepEqual(decideLoan({ INCOME: income(420_000) }).reasons, ["Balance not received"]);
    assert.deepEqual(decideLoan({ INCOME: income(420_000), BANK_SUMMARY: { current_balance: "100" } }).reasons, ["Balance could not be read"]);
  });

  test("too little income is declined whatever the balance", () => {
    const d = decideLoan({ INCOME: income(157_000) }, ["BANK_SUMMARY"]);
    assert.equal(d.outcome, "decline");
    assert.deepEqual(d.reasons, ["Repayments would take 70.1% of monthly income"]);
  });

  test("no income at all is declined without dividing by zero", () => {
    const d = decideLoan({ INCOME: income(0), BANK_SUMMARY: balance(50_000) });
    assert.equal(d.outcome, "decline");
    assert.equal(d.loan.dti, null);
    assert.deepEqual(d.reasons, ["No income to repay from"]);
  });

  test("missing or unreadable income means no decision", () => {
    assert.deepEqual(decideLoan({ BANK_SUMMARY: balance(50_000) }).reasons, ["Income not received"]);
    assert.equal(decideLoan({ INCOME: { gross_annual_income: "12.5" }, BANK_SUMMARY: balance(50_000) }).outcome, "cannot_decide");
  });
});

describe("lender staff view of a consent", { skip: skipWithoutDb }, () => {
  let app: TestApp;
  let f: ReturnType<typeof flows>;

  before(async () => {
    app = await startTestApp();
    f = flows(app);
  });
  after(async () => {
    await app?.close();
  });

  async function fetchAndView(opts: { person: number; bank: "shared" | "declined" }) {
    const { consentId } = await f.approvedLoan(opts);
    const staff = await f.lenderStaff();
    const fetched = await f.call("POST", `/orgs/quicklend/api/consents/${consentId}/fetch`, {}, staff);
    assert.equal(fetched.status, 200, JSON.stringify(fetched.body));
    const res = await f.call("GET", `/orgs/quicklend/api/consents/${consentId}`, undefined, staff);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return { consentId, body: res.body };
  }

  test("someone who shares both gets a decision on both", async () => {
    const { body } = await fetchAndView({ person: 5, bank: "shared" });
    assert.deepEqual(body.received.map((r: { factType: string }) => r.factType), ["INCOME", "BANK_SUMMARY"]);
    assert.equal(body.decision.outcome, "approve");
    assert.deepEqual(body.declined, []);
  });

  test("someone who keeps their balance private is referred, and staff see why", async () => {
    const { body } = await fetchAndView({ person: 6, bank: "declined" });
    assert.deepEqual(body.received.map((r: { factType: string }) => r.factType), ["INCOME"]);
    assert.deepEqual(body.declined, ["BANK_SUMMARY"]);
    assert.equal(body.decision.outcome, "refer");
    assert.deepEqual(body.decision.reasons, ["Balance not shared"]);
  });

  test("the housing scheme can't read the lender's copy", async () => {
    const { consentId } = await fetchAndView({ person: 9, bank: "shared" });
    const res = await f.call("GET", `/orgs/housing-scheme/api/consents/${consentId}`, undefined, await f.housingStaff());
    assert.equal(res.status, 404);
  });

  // Last, because it revokes every bank link in this app.
  test("a bank that refuses isn't reported as the person keeping it private", async () => {
    const { consentId } = await f.approvedLoan({ person: 18, bank: "shared" });
    await app.env.pools.src_bank.query("UPDATE links SET revoked_at = now()");
    const staff = await f.lenderStaff();
    const fetched = await f.call("POST", `/orgs/quicklend/api/consents/${consentId}/fetch`, {}, staff);
    assert.deepEqual(fetched.body.failed, [{ factType: "BANK_SUMMARY", error: "link_revoked" }]);
    const res = await f.call("GET", `/orgs/quicklend/api/consents/${consentId}`, undefined, staff);
    assert.deepEqual(res.body.declined, []);
    assert.deepEqual(res.body.decision.reasons, ["Balance not received"]);
  });
});
