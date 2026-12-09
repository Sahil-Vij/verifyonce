import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { expect, test } from "vitest";
import { AppRoutes } from "../../App.tsx";
import { SIGNED_IN, stubFetch } from "../../test-fetch.ts";

const summary = (id: string, orgName: string) => ({
  id,
  orgId: "org:x",
  orgName,
  purpose: { code: "BENEFIT_ELIGIBILITY", text: "Check eligibility for a government scheme" },
  status: "PENDING",
  createdAt: "2026-12-09T10:00:00Z",
});

test("home shows pending request count", async () => {
  stubFetch({
    ...SIGNED_IN,
    "GET /cm/api/links": [200, { links: [] }],
    "GET /cm/api/requests": (_b, url) => (url.searchParams.get("status") === "pending" ? [200, { requests: [summary("cr_1", "State Housing Scheme (simulated)"), summary("cr_2", "QuickLend (simulated)")] }] : [400]),
  });
  render(
    <MemoryRouter initialEntries={["/app"]}>
      <AppRoutes />
    </MemoryRouter>,
  );
  expect(await screen.findByText("2 pending")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /quicklend/i })).toHaveAttribute("href", "/app/requests/cr_2");
  expect(screen.getByText(/no sources linked yet/i)).toBeInTheDocument();
});

test("signed out, /app shows the sign-in form", async () => {
  stubFetch({ "POST /cm/api/auth/refresh": [401, { error: "invalid_refresh_token" }] });
  render(
    <MemoryRouter initialEntries={["/app"]}>
      <AppRoutes />
    </MemoryRouter>,
  );
  expect(await screen.findByRole("button", { name: /create account/i, pressed: undefined })).toBeInTheDocument();
  expect(screen.getByLabelText(/handle/i)).toBeInTheDocument();
});
