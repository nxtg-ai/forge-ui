/**
 * The page tells the server its mode once, and again when the person changes it. It told it after every
 * state that the server sent, and the server saved it and sent the state again: 120 to 280 times
 * a second in an open window that nobody touched. NEXUS: GoPMO 1.18.7.7.38 (found by its review).
 */
import { afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import App from "../App";
import { ToastProvider } from "../components/feedback/ToastSystem";
import { useEngagement } from "../contexts/EngagementContext";
import { apiClient } from "../services/api-client";

vi.mock("../components/AppContent", () => ({
  AppContent: () => {
    const { mode, setMode } = useEngagement();
    return <button data-testid="app" onClick={() => setMode("ceo")}>{mode}</button>;
  },
  ErrorDisplay: () => null,
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("sends the mode once, and once more after a change", async () => {
  const state = () => ({ phase: "planning", timestamp: new Date().toISOString() });
  vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL) =>
    new Response(JSON.stringify({ success: true, data: String(url).endsWith("/api/state") ? state() : String(url).endsWith("/api/runspaces") ? { runspaces: [] } : null }))));
  // The server: it answers each message with the state, to every window.
  const windows = new Set<(data: unknown) => void>();
  vi.spyOn(apiClient, "subscribe").mockImplementation(((type: string, hear: (data: unknown) => void) => {
    if (type === "state.update") windows.add(hear);
    return () => void windows.delete(hear);
  }) as typeof apiClient.subscribe);
  const sent: unknown[] = [];
  vi.spyOn(apiClient, "sendWSMessage").mockImplementation((_type, payload) => {
    sent.push(payload);
    if (sent.length < 50) setTimeout(() => act(() => windows.forEach((hear) => hear(state()))), 1);
  });
  render(<App />, { wrapper: ToastProvider });
  const page = await screen.findByTestId("app", {}, { timeout: 4000 });
  const quiet = () => act(() => new Promise<void>((ok) => setTimeout(ok, 400)));
  await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0));
  await quiet();
  expect(sent).toEqual([{ engagementMode: "engineer", automationLevel: "conservative" }]);
  fireEvent.click(page);
  await quiet();
  expect(sent.slice(1)).toEqual([{ engagementMode: "ceo", automationLevel: "conservative" }]);
});
