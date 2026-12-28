/**
 * The Architect page says "saved", "approved" and "rejected" only after the server has done it.
 * NEXUS: GoPMO 1.18.7.7.24.
 */
import React from "react";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { apiClient } from "../../../services/api-client";
import { DecisionDetailView } from "../DecisionDetailView";
import { DecisionHistoryPanel } from "../DecisionHistoryPanel";
import { useArchitectData } from "../useArchitectData";
import type { ArchitectDecision } from "../types";

const saved = (id: string, status = "proposed") => ({ id, title: `Door ${id}`, description: "", approach: "Hinges", rationale: "", tradeoffs: [], impact: "low", status, proposedAt: "2026-12-01T10:00:00Z" });
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
const nothing = () => {};
const list = vi.spyOn(apiClient, "getArchitectureDecisions");
const reject = vi.spyOn(apiClient, "rejectArchitectureDecision");
const propose = vi.spyOn(apiClient, "proposeArchitecture");
const answer = (...data: unknown[]) => ({ success: true, data, unreadable: [], folder: "/shop-a" }) as never;

const none: unknown[] = [];
const open = async (messages = none) => {
  const hook = renderHook(({ messages, isConnected = true }: { messages: unknown[]; isConnected?: boolean }) => useArchitectData({ isConnected, messages, clearMessages: nothing, toast }), { initialProps: { messages } });
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  return hook;
};

beforeEach(() => {
  vi.clearAllMocks();
  list.mockResolvedValue(answer(saved("a")));
});

it("rejects on the server, and shows what the file says afterwards", async () => {
  const { result } = await open();
  act(() => result.current.handleSelectDecision(result.current.decisions[0]));
  reject.mockResolvedValue({ success: true, data: saved("a", "rejected") } as never);
  list.mockResolvedValue(answer(saved("a", "rejected")));
  await act(() => result.current.handleReject());
  expect(reject).toHaveBeenCalledWith("a", "/shop-a");
  expect(result.current.selectedDecision?.status).toBe("rejected");
  expect(toast.success).toHaveBeenCalledTimes(1);
  // It is decided, so nothing more is sent.
  await act(() => result.current.handleReject());
  expect(reject).toHaveBeenCalledTimes(1);
});

it("says that it is not rejected when the server refuses", async () => {
  const { result } = await open();
  act(() => result.current.handleSelectDecision(result.current.decisions[0]));
  reject.mockResolvedValue({ success: false, error: "The disk is full" } as never);
  await act(() => result.current.handleReject());
  expect(toast.error).toHaveBeenCalledWith("Not rejected", { message: "The disk is full" });
  expect(toast.success).not.toHaveBeenCalled();
  expect(result.current.decisions[0].status).toBe("proposed");
});

it("gives the reason back when a proposal is not saved, and lists it when it is", async () => {
  const { result } = await open();
  const text = { title: "New", description: "", approach: "", rationale: "", tradeoffs: [], impact: "low" as const };
  propose.mockResolvedValueOnce({ success: false, error: "Another project is open now, so nothing was saved." } as never);
  let problem: string | null = null;
  await act(async () => void (problem = await result.current.handlePropose(text, "/shop-a")));
  expect(problem).toContain("Another project");
  expect(propose).toHaveBeenCalledWith({ ...text, forFolder: "/shop-a" });
  propose.mockResolvedValueOnce({ success: true, data: saved("b") } as never);
  list.mockResolvedValue(answer(saved("b"), saved("a")));
  await act(async () => void (problem = await result.current.handlePropose(text, "/shop-a")));
  expect(problem).toBeNull();
  expect(result.current.decisions.map((d) => d.id)).toEqual(["b", "a"]);
});

it("shows the decisions of the project that is open after a switch, whichever answer comes last", async () => {
  const { result, rerender } = await open();
  act(() => result.current.handleSelectDecision(result.current.decisions[0]));
  let late: (value: never) => void = nothing;
  list.mockReturnValueOnce(new Promise((ok) => (late = ok)));
  rerender({ messages: [{ type: "decision.made" }] });
  list.mockResolvedValue(answer(saved("of-b")));
  rerender({ messages: [{ type: "runspace.activated" }] });
  await waitFor(() => expect(result.current.decisions.map((d) => d.id)).toEqual(["of-b"]));
  await act(async () => late(answer(saved("a"))));
  expect(result.current.decisions.map((d) => d.id)).toEqual(["of-b"]);
  expect(result.current.selectedDecision).toBeNull();
});

it("closes an open decision when another project opens that has one with the same id", async () => {
  const { result, rerender } = await open();
  act(() => result.current.handleSelectDecision(result.current.decisions[0]));
  rerender({ messages: [{ type: "decision.made" }] });
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  expect(result.current.selectedDecision?.id).toBe("a");
  list.mockResolvedValue({ success: true, data: [saved("a")], folder: "/shop-b" } as never);
  rerender({ messages: [{ type: "runspace.activated" }] });
  await waitFor(() => expect(result.current.folder).toBe("/shop-b"));
  expect(result.current.selectedDecision).toBeNull();
});

it("lists what another window saved while its own proposal was refused", async () => {
  const { result, rerender } = await open();
  let refuse: (value: never) => void = nothing;
  propose.mockReturnValueOnce(new Promise((ok) => (refuse = ok)));
  let done: Promise<unknown> = Promise.resolve();
  act(() => void (done = result.current.handlePropose({ title: "New", description: "", approach: "", rationale: "", tradeoffs: [], impact: "low" }, "/shop-a")));
  list.mockResolvedValue(answer(saved("other"), saved("a")));
  rerender({ messages: [{ type: "decision.made" }] });
  await act(async () => {
    refuse({ success: false, error: "The disk is full" } as never);
    await done;
  });
  await waitFor(() => expect(result.current.decisions.map((d) => d.id)).toEqual(["other", "a"]));
});

it("asks again after the connection was lost, and once only", async () => {
  const { result, rerender } = await open();
  rerender({ messages: none, isConnected: false });
  list.mockResolvedValue(answer(saved("of-b")));
  expect(list).toHaveBeenCalledTimes(1);
  rerender({ messages: none, isConnected: true });
  await waitFor(() => expect(result.current.decisions.map((d) => d.id)).toEqual(["of-b"]));
  expect(list).toHaveBeenCalledTimes(2);
});

it("says why there is no list, and names files it cannot read", async () => {
  list.mockResolvedValue({ success: false, error: "The project folder is not there any more" } as never);
  const { result } = await open();
  expect(result.current.loadError).toContain("not there any more");
  const panel = (props: object) => <DecisionHistoryPanel decisions={[]} unreadable={[]} notShown={0} loadError={null} loading={false} selectedId={null} onSelect={nothing} filter="" onFilterChange={nothing} {...props} />;
  const { rerender } = render(panel({ loadError: "gone" }));
  expect(screen.getByRole("alert")).toHaveTextContent("could not be read: gone");
  rerender(panel({ unreadable: ["conflict.json"] }));
  expect(screen.getByTestId("decisions-unreadable")).toHaveTextContent("conflict.json");
  rerender(panel({ notShown: 7 }));
  expect(screen.getByTestId("decisions-not-shown")).toHaveTextContent("7 more files are left out");
  expect(screen.getByText("No decisions in this project yet")).toBeInTheDocument();
});

it("names nobody and shows no agreement that was not counted", () => {
  const reject = vi.fn();
  render(<DecisionDetailView decision={{ ...saved("a"), proposedAt: new Date() } as ArchitectDecision} onApprove={reject} onReject={reject} isApproving={false} />);
  expect(document.body.textContent).not.toMatch(/Unknown|Consensus|\d\s*%| by /);
  fireEvent.click(screen.getByTestId("decision-reject-btn"));
  expect(reject).toHaveBeenCalledTimes(1);
});
