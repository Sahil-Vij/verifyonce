import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { skipWithoutDb } from "./db.ts";
import { flows } from "./flows.ts";
import { startTestApp, type TestApp } from "./harness.ts";

const RANGE = { from: "2026-06-01", to: "2026-08-31" };

describe("bank transactions", { skip: skipWithoutDb }, () => {
  let app: TestApp;
  let f: ReturnType<typeof flows>;

  before(async () => {
    app = await startTestApp();
    f = flows(app);
  });
  after(async () => {
    await app?.close();
  });

  /** Swaps the seeded transactions of one person for the given ones. */
  async function setTransactions(person: number, rows: Array<{ date: string; amount: string; narration: string }>) {
    const bank = app.env.pools.src_bank;
    const { rows: found } = await bank.query("SELECT id FROM subjects WHERE external_id = $1", [`ACCT-${90000000 + person}`]);
    await bank.query("DELETE FROM bank_transactions WHERE subject_id = $1", [found[0].id]);
    await bank.query(
      `INSERT INTO bank_transactions (subject_id, date, amount, type, narration)
       SELECT $1, d, a, 'DEBIT', n FROM unnest($2::date[], $3::bigint[], $4::text[]) AS t(d, a, n)`,
      [found[0].id, rows.map((r) => r.date), rows.map((r) => r.amount), rows.map((r) => r.narration)],
    );
  }

  async function fetchTransactions(consentId: string) {
    const res = await f.call("POST", `/orgs/housing-scheme/api/consents/${consentId}/fetch`, {}, await f.housingStaff());
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.failed, []);
    const { rows } = await app.env.pools.org_housing.query(
      "SELECT data FROM received WHERE consent_id = $1 AND fact_type = 'BANK_TRANSACTIONS'",
      [consentId],
    );
    assert.equal(rows.length, 1);
    return rows[0].data as { rows: Array<Record<string, string>>; truncated: boolean };
  }

  test("only transactions inside the agreed dates are released, newest first", async () => {
    const { consentId, person } = await f.approvedConsent({ transactions: RANGE });
    await setTransactions(person, [
      { date: "2026-05-31", amount: "100", narration: "day before" },
      { date: "2026-06-01", amount: "200", narration: "first day" },
      { date: "2026-07-15", amount: "300", narration: "middle" },
      { date: "2026-08-31", amount: "400", narration: "last day" },
      { date: "2026-09-01", amount: "500", narration: "day after" },
    ]);
    // Both end dates count: the consent screen says "between 1 Jun and 31 Aug".
    assert.deepEqual(await fetchTransactions(consentId), {
      rows: [
        { date: "2026-08-31", amount: "400" },
        { date: "2026-07-15", amount: "300" },
        { date: "2026-06-01", amount: "200" },
      ],
      truncated: false,
    });
  });

  test("more than 500 rows keeps the newest 500 and says so", async () => {
    const { consentId, person } = await f.approvedConsent({ transactions: RANGE });
    const older = { date: "2026-06-01", amount: "1", narration: "oldest" };
    const rest = Array.from({ length: 500 }, (_, i) => ({ date: "2026-07-01", amount: String(1000 + i), narration: "x" }));
    await setTransactions(person, [older, ...rest]);
    const data = await fetchTransactions(consentId);
    assert.equal(data.rows.length, 500);
    assert.equal(data.truncated, true);
    assert.ok(data.rows.every((r) => r.date === "2026-07-01"));
  });

  test("exactly 500 rows isn't marked as cut short", async () => {
    const { consentId, person } = await f.approvedConsent({ transactions: RANGE });
    await setTransactions(person, Array.from({ length: 500 }, (_, i) => ({ date: "2026-07-01", amount: String(i + 1), narration: "x" })));
    const data = await fetchTransactions(consentId);
    assert.equal(data.rows.length, 500);
    assert.equal(data.truncated, false);
  });

  test("no transactions in the range is an empty list, not an error", async () => {
    const { consentId, person } = await f.approvedConsent({ transactions: RANGE });
    await setTransactions(person, []);
    assert.deepEqual(await fetchTransactions(consentId), { rows: [], truncated: false });
  });
});
