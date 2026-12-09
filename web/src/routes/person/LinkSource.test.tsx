import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { expect, test } from "vitest";
import { AppRoutes } from "../../App.tsx";
import { SIGNED_IN, stubFetch } from "../../test-fetch.ts";

test("link flow shows the simulated code and lists the source after confirming", async () => {
  let links: unknown[] = [];
  const calls = stubFetch({
    ...SIGNED_IN,
    "GET /sources/income-tax/about": [200, { demoIdentifiers: [{ externalId: "FAKEP1234F", name: "Asha Demo" }] }],
    "POST /cm/api/links/start": [200, { attemptId: "a-1", sourceId: "src:income-tax", simulatedCode: "482913" }],
    "POST /cm/api/links/confirm": () => {
      links = [{ id: "9", sourceId: "src:income-tax", sourceName: "Income Tax Department (simulated)", hint: "XXXXX1234X" }];
      return [201, links[0]];
    },
    "GET /cm/api/links": () => [200, { links }],
  });
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={["/app/link"]}>
      <AppRoutes />
    </MemoryRouter>,
  );

  await user.click(await screen.findByRole("radio", { name: /income tax/i }));
  await user.type(screen.getByLabelText(/identifier/i), "FAKEP1234F");
  await user.click(screen.getByRole("button", { name: /send code/i }));

  const delivery = await screen.findByRole("status", { name: /simulated delivery/i });
  expect(delivery).toHaveTextContent("482913");

  await user.type(screen.getByLabelText(/code/i), "482913");
  await user.click(screen.getByRole("button", { name: /link source/i }));

  expect(await screen.findByText("Income Tax Department (simulated)")).toBeInTheDocument();
  expect(screen.getByText("XXXXX1234X")).toBeInTheDocument();
  expect(calls.find((c) => c.path === "/cm/api/links/start")?.body).toEqual({ sourceId: "src:income-tax", externalId: "FAKEP1234F" });
  expect(calls.find((c) => c.path === "/cm/api/links/confirm")?.body).toEqual({ attemptId: "a-1", code: "482913" });
});

test("a wrong code says so and keeps the form", async () => {
  stubFetch({
    ...SIGNED_IN,
    "POST /cm/api/links/start": [200, { attemptId: "a-1", sourceId: "src:bank", simulatedCode: "111111" }],
    "POST /cm/api/links/confirm": [400, { error: "wrong_code" }],
  });
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={["/app/link"]}>
      <AppRoutes />
    </MemoryRouter>,
  );
  await user.click(await screen.findByRole("radio", { name: /bank/i }));
  await user.type(screen.getByLabelText(/identifier/i), "ACCT-90000001");
  await user.click(screen.getByRole("button", { name: /send code/i }));
  await user.type(await screen.findByLabelText(/code/i), "000000");
  await user.click(screen.getByRole("button", { name: /link source/i }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/doesn't match/i);
});
