import assert from "node:assert/strict";
import { test } from "node:test";
import { CATALOGUE } from "../src/platform/catalogue.ts";

test("catalogue matches the design", () => {
  assert.deepEqual(CATALOGUE, {
    "src:income-tax": {
      INCOME: ["assessment_year", "gross_annual_income", "filing_status", "verified_on"],
    },
    "src:address-registry": {
      ADDRESS: ["line1", "city", "state", "pincode", "since"],
      IDENTITY: ["name", "date_of_birth", "id_last4"],
    },
    "src:bank": {
      BANK_SUMMARY: ["account_type", "current_balance", "avg_monthly_balance_6m"],
      BANK_TRANSACTIONS: ["date", "amount", "type", "narration"],
    },
  });
});
