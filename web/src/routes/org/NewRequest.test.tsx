import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

test("new request marks items required or optional and posts them", async () => {
  const calls = stubFetch({
    ...HOUSING_SIGNED_IN,
    "POST /orgs/housing-scheme/api/requests": [201, { requestId: "cr_9" }],
    "GET /orgs/housing-scheme/api/requests": [200, { requests: [] }],
  });
  render(
    <MemoryRouter initialEntries={["/org/housing-scheme/new"]}>
      <AppRoutes />
    </MemoryRouter>,
  );
  await userEvent.type(await screen.findByLabelText(/person's handle/i), "priya");

  // The housing preset asks for income and address (required) and a bank summary (optional).
  const bank = screen.getByRole("group", { name: /bank account summary/i });
  expect(within(bank).getByRole("checkbox", { name: /ask for this/i })).toBeChecked();
  await userEvent.click(within(bank).getByRole("radio", { name: /required/i }));
  // Narrow the address fields to city and PIN code.
  const address = screen.getByRole("group", { name: /^address/i });
  await userEvent.click(within(address).getByRole("checkbox", { name: /state/i }));

  await userEvent.click(screen.getByRole("button", { name: /send request/i }));
  expect(await screen.findByText(/request sent/i)).toBeInTheDocument();

  const sent = calls.find((c) => c.method === "POST" && c.path === "/orgs/housing-scheme/api/requests");
  expect(sent?.body).toEqual({
    personHandle: "priya",
    purposeCode: "BENEFIT_ELIGIBILITY",
    items: [
      { factType: "INCOME", fields: ["assessment_year", "gross_annual_income"], required: true },
      { factType: "ADDRESS", fields: ["city", "pincode"], required: true },
      { factType: "BANK_SUMMARY", fields: ["avg_monthly_balance_6m"], required: true },
    ],
    fetchType: "ONETIME",
    maxFetches: 1,
    durationDays: 30,
    dataLifeDays: 30,
  });
});

test("an error from the consent manager is shown in plain words", async () => {
  stubFetch({
    ...HOUSING_SIGNED_IN,
    "POST /orgs/housing-scheme/api/requests": [404, { error: "unknown_person" }],
  });
  render(
    <MemoryRouter initialEntries={["/org/housing-scheme/new"]}>
      <AppRoutes />
    </MemoryRouter>,
  );
  await userEvent.type(await screen.findByLabelText(/person's handle/i), "nobody");
  await userEvent.click(screen.getByRole("button", { name: /send request/i }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/no one with that handle/i);
});
