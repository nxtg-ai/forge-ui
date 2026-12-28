/**
 * What a person sees is measured, or written by a person, or it says that it is not measured.
 * NEXUS: GoPMO 1.18.7.7.23.
 */
import React from "react";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImpactMatrix } from "../components/governance/ImpactMatrix";
import { GovernanceHUD } from "../components/governance/GovernanceHUD";
import { StrategicAdvisor } from "../components/governance/StrategicAdvisor";
import { AppShell } from "../components/layout/AppShell";
import { IntelligenceHub } from "../components/intelligence/IntelligenceHub";
import { MCPSelectionView } from "../components/onboarding/MCPSelectionView";
import { ChiefOfStaffDashboard } from "../components/ChiefOfStaffDashboard";
import { LayoutProvider } from "../contexts/LayoutContext";
import { useConnectionMessage } from "../hooks/useConnectionMessage";
import { useVision } from "../hooks/useForgeIntegration";
import { ImpactAnalysisPanel } from "../pages/architect/ImpactAnalysisPanel";
import { ProposalForm } from "../pages/architect/ProposalForm";
import type { ArchitectDecision } from "../pages/architect/types";
import { AlignmentPanel, VisionContent } from "../pages/vision";
import { apiClient } from "../services/api-client";
import { setOpenFolder } from "../services/open-folder";
import { wsManager } from "../services/ws-manager";
import type { GovernanceState } from "../types/governance.types";

const nothing = () => {};
const words = () => document.body.textContent ?? "";

describe("Vision", () => {
  const show = async (vision: object) => {
    vi.spyOn(apiClient, "getVision").mockResolvedValue({ success: true, data: vision } as never);
    const { result } = renderHook(() => useVision());
    await waitFor(() => expect(result.current.vision).not.toBeNull());
    render(<VisionContent vision={result.current.vision!} progress={null} isEditing={false} onMissionSave={nothing} onStartEdit={nothing} onCancelEdit={nothing} />);
    return result.current.vision!;
  };
  afterEach(() => vi.restoreAllMocks());

  it("shows what the file says and makes up nothing else", async () => {
    await show({ mission: "Sell shoes", strategicGoals: [{ title: "Open the bar", description: "", status: "not-started", progress: 0 }], timeframe: "2 weeks", principles: [] });
    expect(screen.getByText("2 weeks")).toBeInTheDocument();
    expect(screen.getByText("state not measured")).toBeInTheDocument();
    expect(screen.getAllByText("not measured")).toHaveLength(2); // progress and velocity
    expect(screen.getByText("No version - no date in the file")).toBeInTheDocument();
    expect(words()).not.toMatch(/\d\s*(%|x\b)|just now|pending/);
  });

  it("shows the metrics that the file names, without a number for them", async () => {
    await show({ mission: "Sell", statedMetrics: ["50 cups a day"] });
    expect(within(screen.getByTestId("vision-metrics-section")).getByText("50 cups a day")).toBeInTheDocument();
    expect(within(screen.getByTestId("vision-metrics-section")).getByText("not measured")).toBeInTheDocument();
  });

  it("keeps a decision that was typed when its panel closes", () => {
    const panel = <AlignmentPanel vision={null} recentChecks={[]} onCheckAlignment={async () => null} />;
    const first = render(panel);
    fireEvent.change(screen.getByTestId("alignment-input"), { target: { value: "Close the shop" } });
    first.unmount();
    render(panel);
    expect(screen.getByTestId("alignment-input")).toHaveValue("Close the shop");
  });

  it("shows a state and a progress that somebody set", async () => {
    const vision = await show({ mission: "Sell", strategicGoals: [{ title: "Bar", description: "", status: "in-progress", progress: 40 }], version: "2.1", updated: new Date().toISOString() });
    expect(vision.goals[0]).toMatchObject({ measured: true, progress: 40, status: "in-progress" });
    expect(screen.getByText("40%")).toBeInTheDocument();
    expect(screen.getByText("in progress")).toBeInTheDocument();
    expect(screen.getByText(/^v2\.1 - Updated/)).toBeInTheDocument();
  });

  it.each([
    [{ checked: false, aligned: true, score: 1 }, /^Not checked/, /Aligned|100/],
    [{ checked: true, aligned: true, score: 1 }, /^Aligned$/, /Not checked|100/],
    [{ checked: true, aligned: false, score: 0.7 }, /^Needs Review$/, /Not checked|70/],
  ])("the alignment check says when it had nothing to compare with: %j", async (answer, says, saysNot) => {
    render(<AlignmentPanel vision={null} recentChecks={[]} onCheckAlignment={async (decision) => ({ decision, ...answer })} />);
    fireEvent.change(screen.getByTestId("alignment-input"), { target: { value: "Sell the shop" } });
    fireEvent.click(screen.getByTestId("alignment-check-btn"));
    const result = await screen.findByTestId("alignment-result");
    expect(within(result).getByText(says)).toBeInTheDocument();
    expect(result.textContent).not.toMatch(saysNot);
  });
});

describe("Dashboard", () => {
  const show = (state: object) =>
    render(
      <ChiefOfStaffDashboard
        visionData={{ mission: "Sell", goals: [], constraints: [], successMetrics: [], timeframe: "" }}
        projectState={{ phase: null, progress: null, blockers: [], recentDecisions: [], activeAgents: [], healthScore: null, ...state }}
        agentActivity={[]}
        onModeChange={nothing}
        currentMode="engineer"
      />,
    );

  it("says that progress, phase, agents and activity are not there", () => {
    show({});
    expect(screen.getByTestId("dashboard-progress-value")).toHaveTextContent(/^—$/);
    expect(screen.getByTestId("dashboard-progress-source")).toHaveTextContent("Not measured");
    expect(screen.getByText("No phase is set.")).toBeInTheDocument();
    expect(screen.getByText("None. No agent reports to forge-ui yet.")).toBeInTheDocument();
    expect(screen.getByText("Nothing is sent here yet.")).toBeInTheDocument();
  });

  it("shows a phase that has no place on the line", () => {
    show({ phase: "maintenance" });
    expect(screen.getByText("Phase: maintenance")).toBeInTheDocument();
    expect(screen.queryByText("No phase is set.")).not.toBeInTheDocument();
  });

  it.each([
    [1, "Average of 1 workstream, as written in governance.json"],
    [3, "Average of 3 workstreams, as written in governance.json"],
  ])("says what the progress and the health stand on", (progressFrom, source) => {
    show({ progress: 0, progressFrom, healthScore: 100, healthSource: "estimate", healthParts: 2, phase: "testing" });
    expect(screen.getByTestId("dashboard-progress-value")).toHaveTextContent("0%");
    expect(screen.getByTestId("dashboard-progress-source")).toHaveTextContent(source);
    expect(screen.getByTestId("dashboard-health-estimate-label")).toHaveTextContent("estimate from 2 of 4 parts");
    expect(screen.queryByText("No phase is set.")).not.toBeInTheDocument();
  });
});

it("the advisor does not claim an AI or a confidence", () => {
  render(<StrategicAdvisor state={{ workstreams: [], sentinelLog: [], constitution: { confidence: 100, updatedBy: "/frg-init wizard" } } as unknown as GovernanceState} />);
  expect(screen.getByText("From fixed rules, no AI is asked")).toBeInTheDocument();
  expect(screen.getByText("not measured")).toBeInTheDocument();
  expect(words()).not.toMatch(/\d+\s*%|AI-driven|Data-Backed/);
});

it("the workstreams say when nobody wrote a progress", () => {
  const workstreams = [{ id: "a", name: "Shop", status: "active", risk: "low" }, { id: "b", name: "Bar", status: "active", risk: "low", progress: 40 }];
  const advisor = render(<StrategicAdvisor state={{ workstreams: workstreams.slice(0, 1), sentinelLog: [], constitution: {} } as unknown as GovernanceState} />);
  expect(screen.getByText("Average progress: not measured")).toBeInTheDocument();
  advisor.unmount();
  render(<ImpactMatrix workstreams={workstreams as never} />);
  expect(screen.getByText("Progress: not measured")).toBeInTheDocument();
  expect(screen.getByText("40% complete")).toBeInTheDocument();
});

describe("Architect", () => {
  it("says where a proposal is saved, and keeps the text with the reason when it is not", async () => {
    const save = vi.fn().mockResolvedValue("Another project is open now, so nothing was saved.");
    setOpenFolder("/shop-a");
    render(<ProposalForm onCancel={nothing} onSubmit={save} />);
    expect(screen.getByTestId("proposal-where")).toHaveTextContent(".claude/decisions");
    for (const [field, text] of [["title", "Mend the door"], ["description", "It is broken"], ["approach", "New hinges"], ["rationale", "Cheaper"]]) {
      fireEvent.change(screen.getByTestId(`proposal-${field}-input`), { target: { value: text } });
    }
    fireEvent.change(screen.getByTestId("proposal-tradeoffs-input"), { target: { value: "Squeaks\n\n Costs 5 " } });
    // Another window opens another project while this text is being written.
    setOpenFolder("/shop-b");
    fireEvent.submit(screen.getByTestId("proposal-form"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Not saved: Another project is open now");
    expect(save).toHaveBeenCalledWith(
      { title: "Mend the door", description: "It is broken", approach: "New hinges", rationale: "Cheaper", impact: "medium", tradeoffs: ["Squeaks", "Costs 5"] },
      "/shop-a",
    );
    setOpenFolder(undefined);
    expect(screen.getByTestId("proposal-title-input")).toHaveValue("Mend the door");
    expect(screen.getByTestId("proposal-rationale-input")).toHaveValue("Cheaper");
  });

  it("has no numbers for the impact", () => {
    render(<ImpactAnalysisPanel decision={{ id: "d", title: "Mend the door" } as ArchitectDecision} />);
    expect(screen.getAllByText("not measured")).toHaveLength(6);
    expect(words()).not.toMatch(/\d\s*%/);
  });
});

it("the choice of MCP servers says that it is not saved", () => {
  render(<MCPSelectionView suggestions={{ essential: [], recommended: [], optional: [], totalEstimatedSetupTime: "10-15 minutes" }} onSelectionComplete={nothing} onSkip={nothing} />);
  expect(screen.getByTestId("mcp-preview-notice")).toHaveTextContent("does not save or install your choice yet");
  expect(words()).not.toMatch(/\d+ minutes|Our AI/);
});

it("a footer says since when there is a connection, and when there is none", () => {
  const { result, rerender } = renderHook(({ on }) => useConnectionMessage(on), { initialProps: { on: false } });
  expect(result.current).toMatchObject([{ type: "warning", message: "No connection to the server" }]);
  rerender({ on: true });
  expect(result.current).toMatchObject([{ type: "info", message: expect.stringMatching(/^Connected since \d/) }]);
  // A page that is opened later says when the connection began, not when the page did.
  const opened = new Date(2026, 11, 1, 8, 5, 9);
  expect(renderHook(() => useConnectionMessage(true, opened)).result.current[0].message).toBe(`Connected since ${opened.toLocaleTimeString()}`);
});

it("the Intelligence view says how many notes it leaves out, and counts none of them", async () => {
  const card = { id: "a", title: "Tests", category: "rule", content: "Run them", priority: "high", estimatedTokens: 3, source: "native-memory", tags: [], lastUpdated: "2026-12-25T00:00:00Z" };
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ success: true, data: { cards: [card], totalTokens: 3, moreNotes: 1203 } })));
  render(<IntelligenceHub />);
  expect(await screen.findByTestId("intelligence-more-notes")).toHaveTextContent(/^1.?203 more notes are in MEMORY\.md and not counted here\.$/);
  expect(screen.getByText("All (1)")).toBeInTheDocument();
  vi.restoreAllMocks();
});

describe("whatever stands in governance.json", () => {
  const show = () => {
    const files: { now: object } = { now: {} };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
      String(url).endsWith("/governance/state") ? new Response(JSON.stringify({ success: true, data: files.now })) : new Response("{}", { status: 404 }));
    const handlers: [string, (data: unknown) => void][] = [];
    vi.spyOn(wsManager, "subscribe").mockImplementation((type, handler) => {
      const entry = [type, handler] as (typeof handlers)[number];
      handlers.push(entry);
      return () => void handlers.splice(handlers.indexOf(entry), 1);
    });
    vi.spyOn(console, "error").mockImplementation(nothing);
    return {
      open: (constitution: unknown) => {
        files.now = { constitution, workstreams: [], sentinelLog: [] };
        render(<AppShell title="Dashboard" rightPanel={<GovernanceHUD />}><p>Page</p></AppShell>);
      },
      // As the server does it: it has moved to the project before it tells the windows.
      switchTo: (constitution: unknown) => {
        files.now = { constitution, workstreams: [], sentinelLog: [] };
        act(() => {
          for (const [type, data] of [["governance.update", files.now], ["runspace.activated", {}]]) [...handlers].filter(([of]) => of === type).forEach(([, handler]) => handler(data));
        });
      },
    };
  };
  afterEach(() => vi.restoreAllMocks());

  it("a vision that is one text is one line", async () => {
    show().open({ directive: "Sell", vision: "Shoes for all" });
    expect(await screen.findByTestId("constitution-vision-item-0")).toHaveTextContent("Shoes for all");
  });

  it("the page and the header stay, and the panel comes back with the next project by itself", async () => {
    const project = show();
    project.open({ directive: { not: "a text" } });
    expect(await screen.findByText("Governance: this panel cannot be shown")).toBeInTheDocument();
    expect(screen.getByText("Page")).toBeInTheDocument();
    expect(screen.getByTestId("app-shell-header")).toBeInTheDocument();
    project.switchTo({ directive: ["still"], vision: "x", status: { no: 1 } });
    expect(await screen.findByText("Governance: this panel cannot be shown")).toBeInTheDocument();
    project.switchTo({ directive: "Sell shoes" });
    expect(await screen.findByText("Sell shoes")).toBeInTheDocument();
    expect(screen.queryByText(/cannot be shown/)).not.toBeInTheDocument();
  });
});

describe("the panels at the sides", () => {
  const KEY = "nxtg-forge-governance-panel-visible";
  const wide = window.innerWidth;
  const resize = (width: number) => {
    Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true });
    fireEvent(window, new Event("resize"));
  };
  const show = (width: number) => {
    resize(width);
    render(
      <LayoutProvider>
        <AppShell title="Dashboard" rightPanel={<p>Panel</p>} rightPanelTitle="Governance HUD">
          <p>Page</p>
        </AppShell>
      </LayoutProvider>,
    );
  };
  beforeEach(() => localStorage.clear());
  afterEach(() => resize(wide));

  it("are closed at the start in a narrow window, with a button that is always there", async () => {
    localStorage.setItem(KEY, "true"); // what every earlier version saved by itself
    show(390);
    expect(screen.queryByText("Panel")).not.toBeInTheDocument();
    const button = screen.getByRole("button", { name: "Governance HUD" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(button);
    expect(await screen.findByText("Panel")).toBeInTheDocument();
    expect(screen.getByTestId("open-right-panel")).toBeInTheDocument();
  });

  it("keep their place in a wide one, also after it was narrow", async () => {
    show(1400);
    expect(screen.getByText("Panel")).toBeInTheDocument();
    expect(screen.queryByTestId("open-right-panel")).not.toBeInTheDocument();
    act(() => resize(390));
    await waitFor(() => expect(screen.queryByText("Panel")).not.toBeInTheDocument());
    expect(localStorage.getItem(KEY)).toBe("true");
    act(() => resize(1400));
    expect(await screen.findByText("Panel")).toBeInTheDocument();
  });
});
