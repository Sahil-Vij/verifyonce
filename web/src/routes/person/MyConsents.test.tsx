import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { expect, test } from "vitest";
import { AppRoutes } from "../../App.tsx";
import type { Consent } from "../../api.ts";
import { SIGNED_IN, stubFetch } from "../../test-fetch.ts";

const consent = (change: Partial<Consent> = {}): Consent => ({
  id: "c_1",
  requestId: "cr_1",
  orgId: "org:quicklend",
  orgName: "QuickLend (simulated)",
  purpose: { code: "LOAN_UNDERWRITING", text: "Assess a loan application" },
  status: "ACTIVE",
  items: [{ factType: "INCOME", label: "Income", fields: [{ name: "gross_annual_income", label: "Gross annual income" }] }],
  declinedItems: [{ factType: "BANK_SUMMARY", label: "Bank account summary" }],
  fetchCount: 1,
  maxFetches: 3,
  approvedAt: "2099-12-06T10:00:00Z",
  expiresAt: "2100-01-20T10:00:00Z",
  revokedAt: null,
  lastReceivedAt: "2099-12-07T10:00:00Z",
  deleteBy: "2100-01-06T10:00:00Z",
  ...change,
});

function open(routes: Parameters<typeof stubFetch>[0]) {
  const calls = stubFetch({ ...SIGNED_IN, ...routes });
  render(
    <MemoryRouter initialEntries={["/app/consents"]}>
      <AppRoutes />
    </MemoryRouter>,
  );
  return calls;
}

test("revoking asks first, then moves the consent to Past and says what the org keeps", async () => {
  let revoked = false;
  const calls = open({
    "GET /cm/api/consents": (_b, url) => {
      const isPast = url.searchParams.get("state") === "past";
      return [200, { consents: isPast !== revoked ? [] : [consent(revoked ? { status: "REVOKED", revokedAt: "2099-12-08T10:00:00Z" } : {})] }];
    },
    "POST /cm/api/consents/c_1/revoke": () => ((revoked = true), [200, { status: "REVOKED" }]),
  });
  const user = userEvent.setup();

  await user.click(await screen.findByRole("button", { name: "Revoke QuickLend" }));
  expect(screen.getByText(/use this consent to get your data again.*doesn't take back/i)).toBeInTheDocument();
  expect(calls.some((c) => c.method === "POST" && c.path.endsWith("/revoke"))).toBe(false);

  await user.click(screen.getByRole("button", { name: "Yes, revoke" }));
  const past = within(await screen.findByRole("list", { name: "Past consents" }));
  expect(past.getByText("QuickLend received your data on 7 Dec 2099. They must delete it by 6 Jan 2100.")).toBeInTheDocument();
  expect(past.getByText(/you revoked this on 8 dec 2099/i)).toBeInTheDocument();
  expect(past.getByText("Bank account summary: not shared")).toBeInTheDocument();
  expect(screen.getByText("Nobody can get your data right now.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /revoke/i })).not.toBeInTheDocument();
});

test("keeping a consent, or a revoke that fails, leaves it active", async () => {
  const calls = open({
    "GET /cm/api/consents": (_b, url) => [200, { consents: url.searchParams.get("state") === "active" ? [consent({ lastReceivedAt: null, deleteBy: null })] : [] }],
    "POST /cm/api/consents/c_1/revoke": [500, { error: "internal_error" }],
  });
  const user = userEvent.setup();
  expect(await screen.findByText("QuickLend hasn't received anything yet.")).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Revoke QuickLend" }));
  await user.click(screen.getByRole("button", { name: "Keep it" }));
  expect(calls.some((c) => c.path.endsWith("/revoke"))).toBe(false);

  await user.click(screen.getByRole("button", { name: "Revoke QuickLend" }));
  await user.click(screen.getByRole("button", { name: "Yes, revoke" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't revoke this");
  expect(within(screen.getByRole("list", { name: "Active consents" })).getByText("QuickLend")).toBeInTheDocument();
});

test("past consents say why they ended", async () => {
  open({
    "GET /cm/api/consents": (_b, url) => [
      200,
      {
        consents:
          url.searchParams.get("state") === "active"
            ? []
            : [
                consent({ id: "c_2", status: "EXPIRED", expiresAt: "2026-12-01T10:00:00Z", fetchCount: 0, lastReceivedAt: null, deleteBy: null }),
                consent({ id: "c_3", status: "EXHAUSTED", maxFetches: 1, lastReceivedAt: "2026-01-02T10:00:00Z", deleteBy: "2026-01-16T10:00:00Z" }),
              ],
      },
    ],
  });
  expect(await screen.findByText("Expired on 1 Dec 2026. Fetched 0 of 3 times.")).toBeInTheDocument();
  expect(screen.getByText("QuickLend never received any data.")).toBeInTheDocument();
  expect(screen.getByText("Finished. Fetched 1 of 1 time.")).toBeInTheDocument();
  expect(screen.getByText("QuickLend received your data on 2 Jan 2026. They had to delete it by 16 Jan 2026.")).toBeInTheDocument();
});
