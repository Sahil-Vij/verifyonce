import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { expect, test } from "vitest";
import type { RequestDetail } from "../../api.ts";
import { AppRoutes } from "../../App.tsx";
import { SIGNED_IN, stubFetch } from "../../test-fetch.ts";

const income = { factType: "INCOME", label: "Income", required: true, availableFrom: ["src:income-tax"], fields: [{ name: "gross_annual_income", label: "Gross annual income" }] };
const address = { factType: "ADDRESS", label: "Address", required: true, availableFrom: ["src:address-registry"], fields: [{ name: "city", label: "City" }, { name: "pincode", label: "PIN code" }] };
const balance = { factType: "BANK_SUMMARY", label: "Bank account summary", required: false, availableFrom: ["src:bank"], fields: [{ name: "avg_monthly_balance_6m", label: "Average monthly balance (6 months)" }] };
const linked = (sourceId: string, linkId: string, sourceName: string) => [{ linkId, sourceId, sourceName, hint: "XXXX1234" }];

function request(items: RequestDetail["items"]): RequestDetail {
  return {
    id: "cr_1",
    orgId: "org:housing-scheme",
    orgName: "State Housing Scheme (simulated)",
    purpose: { code: "BENEFIT_ELIGIBILITY", text: "Check eligibility for a government scheme" },
    status: "PENDING",
    createdAt: "2026-12-09T10:00:00Z",
    fetchType: "ONETIME",
    maxFetches: 1,
    durationDays: 30,
    dataLifeDays: 14,
    dataRange: null,
    consentId: null,
    items,
  };
}

function show(detail: RequestDetail) {
  const calls = stubFetch({
    ...SIGNED_IN,
    "GET /cm/api/requests/cr_1": [200, detail],
    "POST /cm/api/requests/cr_1/approve": [201, { consentId: "c_1" }],
  });
  render(
    <MemoryRouter initialEntries={["/app/requests/cr_1"]}>
      <AppRoutes />
    </MemoryRouter>,
  );
  return calls;
}

test("the consent screen says who is asking, why, and on what terms", async () => {
  show(request([{ ...income, sources: linked("src:income-tax", "11", "Income Tax Department (simulated)") }]));
  expect(await screen.findByRole("heading", { name: /state housing scheme/i })).toBeInTheDocument();
  expect(screen.getByText("Check eligibility for a government scheme")).toBeInTheDocument();
  expect(screen.getByText("Gross annual income")).toBeInTheDocument();
  expect(screen.getByText("State Housing Scheme will see 1 detail from 1 source, once. They must delete it within 14 days.")).toBeInTheDocument();
  expect(screen.getByText("Within 14 days of receiving it")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Approve and share 1 item" })).toBeEnabled();
  expect(screen.getByText("Once")).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: /income/i })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: /income/i })).toBeDisabled();
});

test("unticking an optional item sends include:false", async () => {
  const calls = show(
    request([
      { ...income, sources: linked("src:income-tax", "11", "Income Tax Department (simulated)") },
      { ...address, sources: linked("src:address-registry", "12", "Address Registry (simulated)") },
      { ...balance, sources: linked("src:bank", "13", "Bank (simulated)") },
    ]),
  );
  const optional = await screen.findByRole("checkbox", { name: /bank account summary/i });
  expect(optional).toBeChecked();
  await userEvent.click(optional);
  await userEvent.click(screen.getByRole("button", { name: /approve/i }));
  expect(await screen.findByText(/you approved/i)).toBeInTheDocument();
  const sent = calls.find((c) => c.method === "POST" && c.path === "/cm/api/requests/cr_1/approve");
  expect(sent?.body).toEqual({
    choices: [
      { itemIndex: 0, include: true, linkId: "11" },
      { itemIndex: 1, include: true, linkId: "12" },
      { itemIndex: 2, include: false },
    ],
  });
});

test("approve disabled when a required item has no linked source", async () => {
  show(
    request([
      { ...income, sources: linked("src:income-tax", "11", "Income Tax Department (simulated)") },
      { ...address, sources: [] },
      { ...balance, sources: [] },
    ]),
  );
  expect(await screen.findByRole("button", { name: /approve/i })).toBeDisabled();
  const addressItem = screen.getByRole("listitem", { name: /address/i });
  expect(within(addressItem).getByRole("link", { name: /link a source/i })).toHaveAttribute("href", "/app/link");
  // An optional item with nothing linked is unticked and can't be ticked.
  const optional = screen.getByRole("checkbox", { name: /bank account summary/i });
  expect(optional).not.toBeChecked();
  expect(optional).toBeDisabled();
});
