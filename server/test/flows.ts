import assert from "node:assert/strict";
import { signUpPerson, type TestApp } from "./harness.ts";

/** Small helpers for tests that need a person, their links and an approved consent. */
export function flows(app: TestApp) {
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

  let staffToken: string | undefined;
  async function housingStaff(): Promise<string> {
    if (!staffToken) {
      const login = await call("POST", "/orgs/housing-scheme/api/auth/login", { email: "staff@housing.example", password: "demo-password-1" });
      assert.equal(login.status, 200, JSON.stringify(login.body));
      staffToken = login.body.accessToken as string;
    }
    return staffToken;
  }

  let lenderToken: string | undefined;
  async function lenderStaff(): Promise<string> {
    if (!lenderToken) {
      const login = await call("POST", "/orgs/quicklend/api/auth/login", { email: "staff@quicklend.example", password: "demo-password-1" });
      assert.equal(login.status, 200, JSON.stringify(login.body));
      lenderToken = login.body.accessToken as string;
    }
    return lenderToken;
  }

  /** One of the seeded people who has approved a loan request for their income and, if they share it, their balance. */
  async function approvedLoan(opts: { person: number; bank: "shared" | "declined" }) {
    const handle = `loan${opts.person}x${Date.now() % 100000}`;
    const token = await signUpPerson(app, handle);
    await link(token, "src:income-tax", `FAKEP${1233 + opts.person}F`);
    await link(token, "src:bank", `ACCT-${90000000 + opts.person}`);
    const created = await call(
      "POST",
      "/orgs/quicklend/api/requests",
      {
        personHandle: handle,
        purposeCode: "LOAN_UNDERWRITING",
        items: [
          { factType: "INCOME", fields: ["gross_annual_income"], required: true },
          { factType: "BANK_SUMMARY", fields: ["avg_monthly_balance_6m"], required: false },
        ],
        fetchType: "ONETIME",
        maxFetches: 1,
        durationDays: 30,
        dataLifeDays: 14,
      },
      await lenderStaff(),
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const choices = opts.bank === "declined" ? [{ itemIndex: 1, include: false }] : [];
    const approved = await call("POST", `/cm/api/requests/${created.body.requestId}/approve`, { choices }, token);
    assert.equal(approved.status, 201, JSON.stringify(approved.body));
    return { consentId: approved.body.consentId as string };
  }

  let people = 0;
  /**
   * A person with income and address linked who has approved a housing request for both.
   * One-time by default; pass maxFetches for an on-demand consent. bank also asks for an optional bank
   * summary (item 2) from a bank the person has linked, which they then share or untick. transactions
   * asks for the dates and amounts of bank transactions in that range instead.
   */
  async function approvedConsent(opts: { maxFetches?: number; bank?: "shared" | "declined"; transactions?: { from: string; to: string } } = {}) {
    const n = ++people;
    const handle = `flow${n}x${Date.now() % 100000}`;
    const token = await signUpPerson(app, handle);
    await link(token, "src:income-tax", `FAKEP${1233 + n}F`);
    await link(token, "src:address-registry", `ADDR-${String(n).padStart(4, "0")}`);
    if (opts.bank || opts.transactions) await link(token, "src:bank", `ACCT-${90000000 + n}`);
    const onDemand = opts.maxFetches !== undefined;
    const created = await call(
      "POST",
      "/orgs/housing-scheme/api/requests",
      {
        personHandle: handle,
        purposeCode: "BENEFIT_ELIGIBILITY",
        items: [
          { factType: "INCOME", fields: ["assessment_year", "gross_annual_income"], required: true },
          { factType: "ADDRESS", fields: ["city", "state", "pincode"], required: true },
          ...(opts.bank ? [{ factType: "BANK_SUMMARY", fields: ["avg_monthly_balance_6m"], required: false }] : []),
          ...(opts.transactions ? [{ factType: "BANK_TRANSACTIONS", fields: ["date", "amount"], required: true }] : []),
        ],
        ...(opts.transactions ? { dataRange: opts.transactions } : {}),
        fetchType: onDemand ? "ON_DEMAND" : "ONETIME",
        maxFetches: opts.maxFetches ?? 1,
        durationDays: 30,
        dataLifeDays: 14,
      },
      await housingStaff(),
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const choices = opts.bank === "declined" ? [{ itemIndex: 2, include: false }] : [];
    const approved = await call("POST", `/cm/api/requests/${created.body.requestId}/approve`, { choices }, token);
    assert.equal(approved.status, 201, JSON.stringify(approved.body));
    return { token, handle, person: n, requestId: created.body.requestId as string, consentId: approved.body.consentId as string };
  }

  return { call, link, housingStaff, lenderStaff, approvedConsent, approvedLoan };
}
