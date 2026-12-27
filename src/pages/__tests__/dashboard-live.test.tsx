/**
 * The Dashboard follows the mode that is chosen in the header, at once. It had an engagement provider
 * of its own, which read the saved mode once, so the page kept the mode from before.
 *
 * NEXUS: GoPMO 1.18.7.7.23.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import DashboardPage from "../dashboard-live";
import { EngagementProvider, useEngagement } from "../../contexts/EngagementContext";
import { LayoutProvider } from "../../contexts/LayoutContext";

// The panels beside the page ask the server; this test is about the mode only.
vi.mock("../../components/governance", () => ({ GovernanceHUD: () => null }));
vi.mock("../../components/terminal", () => ({ ContextWindowHUD: () => null }));
vi.mock("../../components/ChiefOfStaffDashboard", () => ({
  ChiefOfStaffDashboard: ({ currentMode, onModeChange }: { currentMode: string; onModeChange: (mode: string) => void }) => (
    <button data-testid="page" onClick={() => onModeChange("founder")}>{currentMode}</button>
  ),
}));

const Header = () => {
  const { mode, setMode } = useEngagement();
  return <button data-testid="header" onClick={() => setMode("ceo")}>{mode}</button>;
};

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("the mode of the Dashboard", () => {
  it("is the one of the header, in both directions and without a reload", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: false, error: "no server" }), { status: 503 })));
    render(
      <EngagementProvider>
        <LayoutProvider>
          <Header />
          <DashboardPage />
        </LayoutProvider>
      </EngagementProvider>,
    );
    expect(await screen.findByTestId("page")).toHaveTextContent("engineer");
    fireEvent.click(screen.getByTestId("header"));
    expect(screen.getByTestId("page")).toHaveTextContent("ceo");
    fireEvent.click(screen.getByTestId("page"));
    expect(screen.getByTestId("header")).toHaveTextContent("founder");
  });
});
