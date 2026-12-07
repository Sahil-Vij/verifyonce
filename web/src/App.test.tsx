import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { App } from "./App.tsx";

test("shows the product name and what it does", () => {
  render(<App />);
  expect(screen.getByRole("heading", { level: 1, name: "verifyonce" })).toBeInTheDocument();
  expect(screen.getByText(/share only what you choose/i)).toBeInTheDocument();
});
