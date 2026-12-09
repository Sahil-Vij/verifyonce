import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { skipWithoutDb } from "./db.ts";
import { signUpPerson, startTestApp, type TestApp } from "./harness.ts";

const HOUSING = "/orgs/housing-scheme";
const LENDER = "/orgs/quicklend";

const housingAsk = (personHandle: string) => ({
  personHandle,
  purposeCode: "BENEFIT_ELIGIBILITY",
  items: [
    { factType: "INCOME", fields: ["assessment_year", "gross_annual_income"], required: true },
    { factType: "ADDRESS", fields: ["city", "state", "pincode"], required: true },
    { factType: "BANK_SUMMARY", fields: ["avg_monthly_balance_6m"], required: false },
  ],
  fetchType: "ONETIME",
  maxFetches: 1,
  durationDays: 30,
  dataLifeDays: 30,
});

describe("consent requests", { skip: skipWithoutDb }, () => {
  let app: TestApp;
  let priya: string;
  let staff: Record<string, string>;

  async function call(method: string, path: string, body?: unknown, token?: string) {
    const res = await fetch(`${app.url}${path}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  async function staffLogin(path: string, email: string) {
    const res = await call("POST", `${path}/api/auth/login`, { email, password: "demo-password-1" });
    assert.equal(res.status, 200);
    return res.body.accessToken as string;
  }

  before(async () => {
    app = await startTestApp();
    priya = await signUpPerson(app, "priya");
    staff = {
      [HOUSING]: await staffLogin(HOUSING, "staff@housing.example"),
      [LENDER]: await staffLogin(LENDER, "staff@quicklend.example"),
    };
  });
  after(async () => {
    await app?.close();
  });

  const ask = (org: string, body: unknown) => call("POST", `${org}/api/requests`, body, staff[org]);

  test("request appears in the person's pending list", async () => {
    const created = await ask(HOUSING, housingAsk("priya@verifyonce"));
    assert.equal(created.status, 201);
    assert.match(created.body.requestId, /^cr_[0-9a-z]{20,}$/);

    const pending = await call("GET", "/cm/api/requests?status=pending", undefined, priya);
    assert.equal(pending.status, 200);
    const mine = pending.body.requests.find((r: { id: string }) => r.id === created.body.requestId);
    assert.ok(mine, "request is in the inbox");
    assert.equal(mine.orgId, "org:housing-scheme");
    assert.equal(mine.orgName, "State Housing Scheme (simulated)");
    assert.equal(mine.purpose.code, "BENEFIT_ELIGIBILITY");
    assert.equal(mine.status, "PENDING");

    const orgList = await call("GET", `${HOUSING}/api/requests`, undefined, staff[HOUSING]);
    assert.equal(orgList.status, 200);
    assert.deepEqual(
      orgList.body.requests.map((r: { requestId: string; personHandle: string; status: string }) => [r.requestId, r.personHandle, r.status]),
      [[created.body.requestId, "priya", "PENDING"]],
    );
  });

  test("request detail names each field in plain words and lists matching linked sources", async () => {
    const start = await call("POST", "/cm/api/links/start", { sourceId: "src:income-tax", externalId: "FAKEP1234F" }, priya);
    await call("POST", "/cm/api/links/confirm", { attemptId: start.body.attemptId, code: start.body.simulatedCode }, priya);
    const { body } = await ask(HOUSING, housingAsk("priya"));

    const detail = await call("GET", `/cm/api/requests/${body.requestId}`, undefined, priya);
    assert.equal(detail.status, 200);
    const [income, address, balance] = detail.body.items;
    assert.equal(income.label, "Income");
    assert.deepEqual(income.fields, [
      { name: "assessment_year", label: "Assessment year" },
      { name: "gross_annual_income", label: "Gross annual income" },
    ]);
    assert.deepEqual(
      income.sources.map((s: { linkId: string; sourceId: string; hint: string }) => [typeof s.linkId, s.sourceId, s.hint]),
      [["string", "src:income-tax", "XXXXX1234X"]],
    );
    assert.equal(income.required, true);
    assert.deepEqual(address.sources, [], "address registry is not linked yet");
    assert.deepEqual(address.availableFrom, ["src:address-registry"]);
    assert.equal(balance.required, false);
    assert.deepEqual({ ...detail.body, items: undefined, id: undefined, createdAt: undefined }, {
      id: undefined,
      items: undefined,
      createdAt: undefined,
      orgId: "org:housing-scheme",
      orgName: "State Housing Scheme (simulated)",
      purpose: { code: "BENEFIT_ELIGIBILITY", text: "Check eligibility for a government scheme" },
      fetchType: "ONETIME",
      maxFetches: 1,
      durationDays: 30,
      dataLifeDays: 30,
      dataRange: null,
      consentId: null,
      status: "PENDING",
    });
  });

  test("another person cannot see the request", async () => {
    const { body } = await ask(HOUSING, housingAsk("priya"));
    const other = await signUpPerson(app, "ravi");
    assert.equal((await call("GET", `/cm/api/requests/${body.requestId}`, undefined, other)).status, 404);
    assert.equal((await call("GET", "/cm/api/requests/not-an-id", undefined, other)).status, 404);
    const all = await call("GET", "/cm/api/requests?status=all", undefined, other);
    assert.deepEqual(all.body.requests, []);
  });

  test("lender cannot ask for BENEFIT_ELIGIBILITY", async () => {
    const res = await ask(LENDER, housingAsk("priya"));
    assert.equal(res.status, 403);
    assert.equal(res.body.error, "purpose_not_allowed");
    const orgList = await call("GET", `${LENDER}/api/requests`, undefined, staff[LENDER]);
    assert.deepEqual(orgList.body.requests, [], "a refused request is not kept as sent");
  });

  test("each validation rule has its own error", async () => {
    const base = housingAsk("priya");
    const bank = { factType: "BANK_TRANSACTIONS", fields: ["date", "amount"], required: true };
    const cases: Array<[string, Record<string, unknown>, number, string]> = [
      ["unknown person", { personHandle: "nobody" }, 404, "unknown_person"],
      ["unknown purpose", { purposeCode: "MARKETING" }, 403, "purpose_not_allowed"],
      ["no required item", { items: base.items.map((i) => ({ ...i, required: false })) }, 400, "no_required_item"],
      ["no items", { items: [] }, 400, "no_required_item"],
      ["unknown field", { items: [{ factType: "INCOME", fields: ["pan_number"], required: true }] }, 400, "unknown_field"],
      ["unknown fact type", { items: [{ factType: "HEALTH", fields: ["x"], required: true }] }, 400, "unknown_field"],
      ["empty fields", { items: [{ factType: "INCOME", fields: [], required: true }] }, 400, "invalid_request"],
      ["fact type twice", { items: [base.items[0], base.items[0]] }, 400, "invalid_request"],
      ["one-time with 2 fetches", { maxFetches: 2 }, 400, "invalid_fetches"],
      ["on-demand with 11 fetches", { fetchType: "ON_DEMAND", maxFetches: 11 }, 400, "invalid_fetches"],
      ["on-demand with 0 fetches", { fetchType: "ON_DEMAND", maxFetches: 0 }, 400, "invalid_fetches"],
      ["unknown fetch type", { fetchType: "PERIODIC" }, 400, "invalid_fetches"],
      ["duration 0", { durationDays: 0 }, 400, "invalid_duration"],
      ["duration 366", { durationDays: 366 }, 400, "invalid_duration"],
      ["data life 91", { dataLifeDays: 91 }, 400, "invalid_data_life"],
      ["data life 1.5", { dataLifeDays: 1.5 }, 400, "invalid_data_life"],
      ["range without transactions", { dataRange: { from: "2026-06-01", to: "2026-12-01" } }, 400, "invalid_data_range"],
      ["transactions without range", { items: [bank] }, 400, "invalid_data_range"],
      ["range over 12 months", { items: [bank], dataRange: { from: "2025-11-01", to: "2026-12-01" } }, 400, "invalid_data_range"],
      ["range backwards", { items: [bank], dataRange: { from: "2026-12-01", to: "2026-06-01" } }, 400, "invalid_data_range"],
      ["range not a date", { items: [bank], dataRange: { from: "June", to: "2026-06-01" } }, 400, "invalid_data_range"],
    ];
    for (const [name, change, status, error] of cases) {
      const res = await ask(HOUSING, { ...base, ...change });
      assert.equal(res.status, status, `${name}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.error, error, name);
      if (status === 400) assert.equal(typeof res.body.detail, "string", `${name} explains itself`);
    }
  });

  test("a bank-transactions request with a 12-month range is accepted", async () => {
    const res = await ask(HOUSING, {
      ...housingAsk("priya"),
      items: [{ factType: "BANK_TRANSACTIONS", fields: ["date", "amount", "type"], required: true }],
      dataRange: { from: "2025-12-01", to: "2026-12-01" },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
  });

  test("request body from an unsigned caller is refused", async () => {
    const res = await call("POST", "/cm/consent-requests", { ...housingAsk("priya"), orgId: "org:housing-scheme" });
    assert.equal(res.status, 401);
  });

  test("only orgs may send consent requests, and only as themselves", async () => {
    const fromSource = await app.send("src_bank", "cm", "POST", "/consent-requests", housingAsk("priya"));
    assert.equal(fromSource.status, 403);
    // Signed by the lender: the purpose check uses the signer, so the housing purpose is refused.
    const asLender = await app.send("org_quicklend", "cm", "POST", "/consent-requests", housingAsk("priya"));
    assert.equal(asLender.status, 403);
    assert.equal(asLender.body.error, "purpose_not_allowed");
  });

  test("staff must be signed in to send or list requests", async () => {
    assert.equal((await call("POST", `${HOUSING}/api/requests`, housingAsk("priya"))).status, 401);
    assert.equal((await call("GET", `${HOUSING}/api/requests`)).status, 401);
    // A lender's staff token is not valid at the housing portal.
    assert.equal((await call("GET", `${HOUSING}/api/requests`, undefined, staff[LENDER])).status, 401);
  });
});
