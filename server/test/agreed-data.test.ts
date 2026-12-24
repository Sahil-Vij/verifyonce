import assert from "node:assert/strict";
import { test } from "node:test";
import { withinConsent } from "../src/orgs/fetch.ts";

const range = { from: "2026-06-01", to: "2026-08-31" };
const income = { factType: "INCOME", fields: ["gross_annual_income"] } as const;
const transactions = { factType: "BANK_TRANSACTIONS", fields: ["date", "amount"] } as const;

test("a field nobody agreed to fails the check", () => {
  assert.equal(withinConsent({ gross_annual_income: "1" }, income, null), true);
  assert.equal(withinConsent({ gross_annual_income: "1", filing_status: "FILED" }, income, null), false);
});

test("every transaction is checked for fields and dates", () => {
  const check = (rows: unknown, extra = {}) => withinConsent({ rows, truncated: false, ...extra }, transactions, range);
  assert.equal(check([]), true);
  assert.equal(check([{ date: "2026-06-01", amount: "1" }, { date: "2026-08-31", amount: "1" }]), true);
  assert.equal(check([{ date: "2026-07-01", amount: "1", narration: "RENT" }]), false);
  assert.equal(check([{ date: "2026-05-31", amount: "1" }]), false);
  assert.equal(check([{ date: "2026-09-01", amount: "1" }]), false);
  assert.equal(check([], { balance: "1" }), false);
  assert.equal(check("nope"), false);
  assert.equal(check([null]), false);
});
