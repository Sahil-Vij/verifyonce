import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { expect, test } from "vitest";
import { AppRoutes } from "../../App.tsx";
import { stubFetch, type Reply } from "../../test-fetch.ts";

const HOUSING_SIGNED_IN = {
  "POST /orgs/housing-scheme/api/auth/refresh": [200, { accessToken: "staff-token" }],
  "GET /orgs/housing-scheme/api/me": [200, { id: "1", email: "staff@housing.example", name: "Housing scheme officer" }],
  "GET /orgs/housing-scheme/api/about": [
    200,
    { id: "org:housing-scheme", name: "State Housing Scheme (simulated)", purposes: ["BENEFIT_ELIGIBILITY"], demoLogin: { email: "staff@housing.example", password: "demo-password-1" } },
  ],
} satisfies Record<string, Reply>;

const received = (decision: unknown) => [
  200,
  {
    consentId: "c_7",
    received: [
      {
        factType: "INCOME",
        sourceId: "src:income-tax",
        data: { assessment_year: "2026-27", gross_annual_income: "24000000" },
        receivedAt: "2026-12-23T05:30:00.000Z",
        deleteAfter: "2027-01-06T05:30:00.000Z",
      },
      {
        factType: "ADDRESS",
        sourceId: "src:address-registry",
        data: { city: "Pune", state: "Maharashtra", pincode: "411001" },
        receivedAt: "2026-12-23T05:30:00.000Z",
        deleteAfter: "2027-01-06T05:30:00.000Z",
      },
    ],
    declined: [],
    decision,
  },
] satisfies Reply;

function renderDecision() {
  render(
    <MemoryRouter initialEntries={["/org/housing-scheme/consents/c_7"]}>
      <AppRoutes />
    </MemoryRouter>,
  );
}

test("shows the decision and the received values in plain words", async () => {
  stubFetch({ ...HOUSING_SIGNED_IN, "GET /orgs/housing-scheme/api/consents/c_7": received({ outcome: "eligible", reasons: [] }) });
  renderDecision();
  expect(await screen.findByRole("heading", { name: /^eligible$/i })).toBeInTheDocument();
  expect(screen.getByText("₹2,40,000")).toBeInTheDocument();
  expect(screen.getByText("Gross annual income")).toBeInTheDocument();
  expect(screen.getByText("Maharashtra")).toBeInTheDocument();
  expect(screen.getAllByText(/delete by 6 jan 2027/i).length).toBeGreaterThan(0);
});

test("a refusal lists its reasons", async () => {
  stubFetch({
    ...HOUSING_SIGNED_IN,
    "GET /orgs/housing-scheme/api/consents/c_7": received({ outcome: "not_eligible", reasons: ["Income above ₹3,00,000"] }),
  });
  renderDecision();
  expect(await screen.findByRole("heading", { name: /not eligible/i })).toBeInTheDocument();
  expect(screen.getByText("Income above ₹3,00,000")).toBeInTheDocument();
});

test("before a fetch it says there's nothing yet", async () => {
  stubFetch({ ...HOUSING_SIGNED_IN, "GET /orgs/housing-scheme/api/consents/c_7": [404, { error: "nothing_received" }] });
  renderDecision();
  expect(await screen.findByText(/nothing has been fetched/i)).toBeInTheDocument();
});

test("bank transactions show as a table with only the shared columns", async () => {
  const reply = received({ outcome: "eligible", reasons: [] });
  const transactions = {
    factType: "BANK_TRANSACTIONS",
    sourceId: "src:bank",
    data: {
      rows: [
        { date: "2026-08-31", amount: "2000000", type: "CREDIT" },
        { date: "2026-06-01", amount: "94050", type: "DEBIT" },
      ],
      truncated: true,
    },
    receivedAt: "2026-12-23T05:30:00.000Z",
    deleteAfter: "2027-01-06T05:30:00.000Z",
  };
  stubFetch({
    ...HOUSING_SIGNED_IN,
    "GET /orgs/housing-scheme/api/consents/c_7": [200, { ...reply[1], received: [transactions] }],
  });
  renderDecision();
  expect((await screen.findAllByRole("columnheader")).map((h) => h.textContent)).toEqual(["Date", "Amount", "Money in or out"]);
  expect(screen.getAllByRole("row").slice(1).map((r) => r.textContent)).toEqual(["31 Aug 2026₹20,000In", "1 Jun 2026₹940.50Out"]);
  expect(screen.getByRole("cell", { name: "₹20,000" })).toBeInTheDocument();
  expect(screen.getByRole("cell", { name: "₹940.50" })).toBeInTheDocument();
  expect(screen.getByText(/only the newest 2 are shown/i)).toBeInTheDocument();
});

const LENDER_SIGNED_IN = {
  "POST /orgs/quicklend/api/auth/refresh": [200, { accessToken: "staff-token" }],
  "GET /orgs/quicklend/api/me": [200, { id: "1", email: "staff@quicklend.example", name: "QuickLend underwriter" }],
  "GET /orgs/quicklend/api/about": [
    200,
    { id: "org:quicklend", name: "QuickLend (simulated)", purposes: ["LOAN_UNDERWRITING"], demoLogin: { email: "staff@quicklend.example", password: "demo-password-1" } },
  ],
} satisfies Record<string, Reply>;

test("the lender sees the loan terms and which item was kept private", async () => {
  const reply = received({
    outcome: "refer",
    reasons: ["Balance not shared"],
    loan: { amount: "10000000", months: 12, annualRate: 0.18, emi: "916800", dti: 0.262 },
  });
  stubFetch({
    ...LENDER_SIGNED_IN,
    "GET /orgs/quicklend/api/consents/c_7": [200, { ...reply[1], received: reply[1].received.slice(0, 1), declined: ["BANK_SUMMARY"] }],
  });
  render(
    <MemoryRouter initialEntries={["/org/quicklend/consents/c_7"]}>
      <AppRoutes />
    </MemoryRouter>,
  );
  expect(await screen.findByRole("heading", { name: /refer to an underwriter/i })).toBeInTheDocument();
  expect(screen.getByText("Loan decision")).toBeInTheDocument();
  expect(screen.getByText("₹1,00,000 over 12 months at 18% a year is ₹9,168 a month, 26.2% of their income.")).toBeInTheDocument();
  expect(screen.getByText("Balance not shared")).toBeInTheDocument();
  expect(screen.getByText(/^not shared: bank/i)).toBeInTheDocument();
});
