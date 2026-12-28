/**
 * The Dashboard follows the mode that is chosen in the header, at once. It had an engagement provider
 * of its own, which read the saved mode once, so the page kept the mode from before.
 *
 * NEXUS: GoPMO 1.18.7.7.23.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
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

/** The page with a server that answers these addresses; every other one is down. */
const page = (answers: Record<string, unknown>) => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const data = answers[String(url)];
    return data === undefined
      ? new Response(JSON.stringify({ success: false, error: "no server" }), { status: 503 })
      : new Response(JSON.stringify({ success: true, data }));
  }));
  return render(<EngagementProvider><LayoutProvider><DashboardPage projectName="Shop A" /></LayoutProvider></EngagementProvider>);
};

describe("the Agents tab with the worker pool on", () => {
  const worker = (id: string, tasksCompleted: number, tasksFailed: number) => ({
    id, status: "idle", metrics: { tasksCompleted, tasksFailed, avgTaskDuration: 0 },
  });

  it.each([
    ["no run ended", worker("worker-1a2b3c4d", 0, 0), "not measured", 0],
    ["all failed", worker("worker-1a2b3c4d", 0, 3), "0%", 3],
    ["one of three failed", worker("worker-1a2b3c4d", 2, 1), "67%", 3],
  ])("%s", async (_what, one, words, ended) => {
    page({ "/api/workers": { workers: [one] } });
    fireEvent.click(await screen.findByTestId("live-dashboard-view-agents"));
    // It stands twice: beside the bar and under "Success". The 75 % stood here for every worker.
    const row = await screen.findByTestId("agent-collab-list-item-worker-1a2b3c4d");
    expect(within(row).getAllByText(words)).toHaveLength(2);
    expect(row).not.toHaveTextContent("75%");
    expect(row).toHaveTextContent(`Runs${ended}`);
    expect(row).toHaveTextContent("Worker 1a2b3c");
    fireEvent.mouseEnter(screen.getByTestId("agent-collab-node-worker-1a2b3c4d"));
    expect(screen.getByTestId("agent-collab-node-worker-1a2b3c4d")).toHaveTextContent(`Success:${words}`);
  });

  it("draws no line between two workers, because none is measured", async () => {
    page({ "/api/workers": { workers: [worker("one", 1, 0), worker("two", 1, 0)] } });
    fireEvent.click(await screen.findByTestId("live-dashboard-view-agents"));
    expect(await screen.findAllByTestId(/^agent-collab-node-/)).toHaveLength(2);
    expect(screen.queryAllByTestId(/^agent-collab-edge-/)).toHaveLength(0);
  });
});

it("the search on the Dashboard names the project that the app says is open", async () => {
  page({});
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  expect((await screen.findByText("Project:")).parentElement).toHaveTextContent("Project:Shop A");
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
