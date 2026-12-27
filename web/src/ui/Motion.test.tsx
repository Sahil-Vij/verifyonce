import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { expect, test, vi } from "vitest";
import { AppRoutes } from "../App.tsx";
import { SIGNED_IN, stubFetch } from "../test-fetch.ts";

// A slow or failed download of the animation code.
vi.mock("./motionFeatures.ts", () => new Promise(() => {}));

const open = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
    </MemoryRouter>,
  );

// Not toBeVisible: a stuck animation leaves opacity at 0.001, which that counts as visible.
function expectShown(el: HTMLElement) {
  for (let e: HTMLElement | null = el; e; e = e.parentElement) {
    expect(Number(getComputedStyle(e).opacity || 1)).toBe(1);
    expect(e.style.height).not.toBe("0px");
  }
}

test("the revoke confirmation shows without the animation code", async () => {
  const consent = {
    id: "c_1",
    orgName: "QuickLend (simulated)",
    purpose: { code: "LOAN_UNDERWRITING", text: "Assess a loan application" },
    status: "ACTIVE",
    items: [],
    declinedItems: [],
    fetchCount: 0,
    maxFetches: 3,
    expiresAt: "2099-01-20T10:00:00Z",
    lastReceivedAt: null,
    deleteBy: null,
  };
  stubFetch({ ...SIGNED_IN, "GET /cm/api/consents": (_b, url) => [200, { consents: url.searchParams.get("state") === "active" ? [consent] : [] }] });
  open("/app/consents");
  await userEvent.click(await screen.findByRole("button", { name: "Revoke QuickLend" }));
  expectShown(screen.getByRole("button", { name: "Yes, revoke" }));
  await userEvent.click(screen.getByRole("button", { name: "Keep it" }));
  expect(screen.queryByRole("button", { name: "Yes, revoke" })).not.toBeInTheDocument();
});

test("the consent sentence shows without the animation code", async () => {
  const item = (factType: string, label: string, required: boolean) => ({
    factType,
    label,
    required,
    fields: [{ name: "f", label: "A field" }],
    availableFrom: [],
    sources: [{ linkId: factType, sourceId: `src:${factType}`, sourceName: "Bank", hint: "1234" }],
  });
  stubFetch({
    ...SIGNED_IN,
    "GET /cm/api/requests/cr_1": [
      200,
      { id: "cr_1", orgName: "QuickLend", purpose: { text: "Assess a loan application" }, status: "PENDING", fetchType: "ONETIME", maxFetches: 1, durationDays: 30, dataLifeDays: 14, dataRange: null, items: [item("INCOME", "Income", true), item("BANK_SUMMARY", "Bank account summary", false)] },
    ],
  });
  open("/app/requests/cr_1");
  expectShown(await screen.findByText(/will see 2 details from 2 sources/));
  await userEvent.click(screen.getByRole("checkbox", { name: "Bank account summary" }));
  expectShown(screen.getByText(/will see 1 detail from 1 source/));
});
