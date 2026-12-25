/**
 * What the app does with "New Project": which view comes next, and in which project the five steps are
 * saved. The screens are left out here and have tests of their own. NEXUS: GoPMO 1.18.7.7.23.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../App";
import type { AppContentProps } from "../components/AppContent";
import { ToastProvider } from "../components/feedback/ToastSystem";
import type { CreatedProject } from "../hooks/useProjects";

let app: AppContentProps;
vi.mock("../components/AppContent", () => ({
  AppContent: (props: AppContentProps) => ((app = props), <main data-testid="app">{props.currentView}</main>),
}));

let sent: Array<{ call: string; body: unknown }>;
let answers: Record<string, [number, object]>;
beforeEach(async () => {
  sent = [];
  answers = {
    "GET /api/runspaces": [200, { success: true, data: { runspaces: [], activeRunspaceId: null, openFolder: "/work/a" } }],
    "PUT /api/vision": [200, { success: true, data: {} }],
    "POST /api/runspaces/a/switch": [200, { success: true, data: {} }],
    "POST /api/mcp/suggestions": [500, { success: false, error: "no claude" }],
  };
  vi.stubGlobal("fetch", async (url: RequestInfo | URL, init: RequestInit = {}) => {
    const call = `${init.method ?? "GET"} ${String(url)}`;
    // The ticket for the live connection is no save.
    if (init.method && init.method !== "GET" && !call.endsWith("/api/ws-token")) sent.push({ call, body: JSON.parse(String(init.body ?? "null")) });
    const [status, body] = answers[call] ?? [200, { success: true, data: null }];
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  });
  render(<App />, { wrapper: ToastProvider });
  await screen.findByTestId("app", {}, { timeout: 4000 });
});
afterEach(() => vi.unstubAllGlobals());

const created = (needsVision: boolean) => ({ project: { id: "b", displayName: "Shop", path: "/work/b" }, needsVision }) as CreatedProject;
const answered = { mission: "Sell shoes", goals: [], constraints: [], successMetrics: [], timeframe: "" } as unknown as Parameters<AppContentProps["handleVisionCapture"]>[0];

it("asks for the folder first, and saves nothing for it", async () => {
  act(() => app.handleManageProjects());
  act(() => app.handleNewProject());
  expect([app.showNewProject, app.showProjectsManagement, app.currentView]).toEqual([true, false, "dashboard"]);
  expect(sent).toEqual([]);
});

it("goes to the steps only for a project without a vision", () => {
  act(() => app.handleProjectCreated(created(false)));
  expect([app.currentView, app.stepsFor, app.showNewProject]).toEqual(["dashboard", null, false]);
  act(() => app.handleProjectCreated(created(true)));
  expect([app.currentView, app.stepsFor?.displayName]).toEqual(["vision-capture", "Shop"]);
});

it("saves the steps for the project they were opened for, and only as its first vision", async () => {
  act(() => app.handleProjectCreated(created(true)));
  await act(() => app.handleVisionCapture(answered));
  expect(sent[0]).toEqual({ call: "PUT /api/vision", body: { mission: "Sell shoes", forFolder: "/work/b", onlyIfNone: true } });
  await waitFor(() => expect(app.currentView).toBe("dashboard"));
});

it("stays on the steps with the reason when the server refuses to save them", async () => {
  answers["PUT /api/vision"] = [409, { success: false, error: "Another project is open now, so nothing was saved." }];
  act(() => app.handleProjectCreated(created(true)));
  await act(() => expect(app.handleVisionCapture(answered)).rejects.toThrow("Another project is open now, so nothing was saved."));
  expect(app.currentView).toBe("vision-capture");
  expect(sent).toHaveLength(1);
});

it.each([
  ["another project is opened", () => app.handleRunspaceSwitch("a")],
  ["the person wants to do them later", async () => app.handleVisionLater()],
])("ends the steps when %s", async (_what, leave) => {
  act(() => app.handleProjectCreated(created(true)));
  await act(leave);
  expect([app.currentView, app.stepsFor]).toEqual(["dashboard", null]);
});

it("keeps the steps when the person opens their project again, after another window had opened a different one", async () => {
  act(() => app.handleProjectCreated(created(true)));
  await act(() => app.handleRunspaceSwitch("b"));
  expect([app.currentView, app.stepsFor?.displayName]).toEqual(["vision-capture", "Shop"]);
});

it("says why a project could not be opened, and leaves the steps as they are", async () => {
  answers["POST /api/runspaces/a/switch"] = [500, { success: false, error: "Runspace not found: a" }];
  act(() => app.handleProjectCreated(created(true)));
  await act(() => app.handleRunspaceSwitch("a"));
  expect(await screen.findByText("Runspace not found: a")).toBeInTheDocument();
  expect(app.currentView).toBe("vision-capture");
});
