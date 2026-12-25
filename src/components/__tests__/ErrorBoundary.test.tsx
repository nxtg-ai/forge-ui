// NEXUS: GoPMO 1.18.7.7.23. The error page sent people to an archived repository, where nobody can open an issue.
import { expect, test, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { ErrorBoundary } from "../ErrorBoundary";

test("the error page leads to the issues of this repository", () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  const Broken = () => {
    throw new Error("broken on purpose");
  };
  render(
    <ErrorBoundary>
      <Broken />
    </ErrorBoundary>,
  );
  expect(screen.getByRole("link", { name: "GitHub Issues" })).toHaveAttribute("href", "https://github.com/nxtg-ai/forge-ui/issues");
  quiet.mockRestore();
});
