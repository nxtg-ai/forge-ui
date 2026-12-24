/**
 * A project without a vision opens the app like any other: no screen stands in front of it. Up to
 * v3.5.19 a made-up vision hid that there was one. NEXUS: GoPMO 1.18.7.7.22.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import App from "../App";
import { ToastProvider } from "../components/feedback/ToastSystem";

const reply = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let vision: () => Response;

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL) => (String(url).endsWith("/api/vision") ? vision() : reply(200, { success: true, data: String(url).endsWith("/api/runspaces") ? { runspaces: [] } : null }))));
});
afterEach(() => vi.unstubAllGlobals());

it.each([
  ["has no vision", () => reply(200, { success: true, data: null }), "This project has no vision yet.", 1],
  ["has a vision without a mission", () => reply(200, { success: true, data: { mission: "", principles: ["Fresh bread"] } }), "This project has no vision yet.", 1],
  ["has a vision that cannot be read", () => reply(500, { success: false, error: "Invalid vision" }), "The vision in .claude/VISION.md could not be read. The file is left as it is.", 0],
])("shows the app when the project %s", async (_name, answer, text, offers) => {
  vision = answer;
  render(<ToastProvider><App /></ToastProvider>);
  expect(await screen.findByTestId("app-header", {}, { timeout: 8000 })).toBeInTheDocument();
  expect(await screen.findByTestId("dashboard-mission-text", {}, { timeout: 8000 })).toHaveTextContent(text);
  expect(screen.queryAllByTestId("dashboard-write-vision")).toHaveLength(offers);
}, 20_000);
