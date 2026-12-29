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

const request = (requestId: string, personHandle: string, status: string, consentId: string | null) => ({
  requestId,
  personHandle,
  purposeCode: "BENEFIT_ELIGIBILITY",
  items: [
    { factType: "INCOME", required: true },
    { factType: "ADDRESS", required: true },
  ],
  status,
  consentId,
  createdAt: "2026-12-18T05:30:00.000Z",
});

function renderRequests() {
  render(
    <MemoryRouter initialEntries={["/org/housing-scheme"]}>
      <AppRoutes />
    </MemoryRouter>,
  );
}

test("only approved requests can be fetched, and the result says what arrived", async () => {
  const calls = stubFetch({
    ...HOUSING_SIGNED_IN,
    "GET /orgs/housing-scheme/api/requests": [
      200,
      { requests: [request("cr_2", "priya", "APPROVED", "c_7"), request("cr_1", "arjun", "PENDING", null)] },
    ],
    "POST /orgs/housing-scheme/api/consents/c_7/fetch": [200, { sessionId: "s_1", received: ["INCOME", "ADDRESS"], failed: [], declined: [] }],
  });
  renderRequests();

  const [approved, pending] = await screen.findAllByRole("listitem");
  expect(within(pending!).getByText(/waiting for an answer/i)).toBeInTheDocument();
  expect(within(pending!).queryByRole("button", { name: /fetch/i })).toBeNull();

  await userEvent.click(within(approved!).getByRole("button", { name: /fetch data/i }));
  expect(await within(approved!).findByText(/received income, address/i)).toBeInTheDocument();
  expect(calls.filter((c) => c.path === "/orgs/housing-scheme/api/consents/c_7/fetch")).toHaveLength(1);
  expect(within(approved!).getByRole("link", { name: /see the data and decision/i })).toHaveAttribute("href", "/org/housing-scheme/consents/c_7");
});

test("a used-up consent is explained in plain words", async () => {
  stubFetch({
    ...HOUSING_SIGNED_IN,
    "GET /orgs/housing-scheme/api/requests": [200, { requests: [request("cr_2", "priya", "APPROVED", "c_7")] }],
    "POST /orgs/housing-scheme/api/consents/c_7/fetch": [409, { error: "consent_exhausted" }],
  });
  renderRequests();
  await userEvent.click(await screen.findByRole("button", { name: /fetch data/i }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/already been fetched/i);
});

test("a rejected request says so and offers nothing to fetch", async () => {
  stubFetch({
    ...HOUSING_SIGNED_IN,
    "GET /orgs/housing-scheme/api/requests": [200, { requests: [request("cr_3", "meera", "REJECTED", null)] }],
  });
  renderRequests();
  expect(await screen.findByText(/declined/i)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /fetch/i })).toBeNull();
});

test("a withdrawn consent can't be fetched, but earlier data is still reachable", async () => {
  stubFetch({
    ...HOUSING_SIGNED_IN,
    "GET /orgs/housing-scheme/api/requests": [200, { requests: [request("cr_4", "kabir", "REVOKED", "c_9")] }],
  });
  renderRequests();
  expect(await screen.findByText("Withdrawn")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /fetch/i })).toBeNull();
  expect(screen.getByRole("link", { name: /see the data and decision/i })).toHaveAttribute("href", "/org/housing-scheme/consents/c_9");
});
