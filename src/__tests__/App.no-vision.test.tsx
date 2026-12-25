/**
 * A project without a vision opens the app like any other: no screen stands in front of it. Up to
 * v3.5.19 a made-up vision hid that there was one. The screens themselves are left out here; the
 * whole app is opened in a browser by terminal-roundtrip.e2e.mjs. NEXUS: GoPMO 1.18.7.7.22.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import App from "../App";
import { ToastProvider } from "../components/feedback/ToastSystem";

vi.mock("../components/AppContent", () => ({
  AppContent: ({ currentView }: { currentView: string }) => <main data-testid="app">{currentView}</main>,
  ErrorDisplay: () => null,
}));

const reply = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let vision: () => Response;

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL) => (String(url).endsWith("/api/vision") ? vision() : reply(200, { success: true, data: String(url).endsWith("/api/runspaces") ? { runspaces: [] } : null }))),
  );
});
afterEach(() => vi.unstubAllGlobals());

it.each([
  ["has no vision", () => reply(200, { success: true, data: null })],
  ["has a vision without a mission", () => reply(200, { success: true, data: { mission: "", principles: ["Fresh bread"] } })],
  ["has a vision that cannot be read", () => reply(500, { success: false, error: "Invalid vision" })],
])("shows the app when the project %s", async (_name, answer) => {
  vision = answer;
  render(<App />, { wrapper: ToastProvider });
  expect(await screen.findByTestId("app", {}, { timeout: 4000 })).toHaveTextContent("dashboard");
});
