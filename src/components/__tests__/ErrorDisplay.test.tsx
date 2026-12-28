/**
 * A file that cannot be read is not a lost connection. NEXUS: GoPMO 1.18.7.7.47.
 */
import React from "react";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ErrorDisplay } from "../AppContent";
import { useServerConnected } from "../../hooks/useServerConnected";
import { wsManager } from "../../services/ws-manager";

it("says whether the connection is the reason, and asks again on request", () => {
  const again = vi.fn();
  const { rerender, container } = render(<ErrorDisplay errors={["Line 4 has no date"]} connected onRetry={again} />);
  expect(screen.getByTestId("error-display")).toHaveTextContent("Something could not be readLine 4 has no date");
  expect(container.textContent).not.toMatch(/connect/i);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(again).toHaveBeenCalledTimes(1);
  rerender(<ErrorDisplay errors={["Failed to fetch"]} connected={false} onRetry={again} />);
  expect(screen.getByTestId("error-display")).toHaveTextContent("No connection to the server");
  rerender(<ErrorDisplay errors={[]} connected={false} onRetry={again} />);
  expect(container).toBeEmptyDOMElement();
});

it("the header follows the connection itself", () => {
  const listen = vi.spyOn(wsManager, "onStateChange").mockReturnValue(() => true);
  const { result } = renderHook(() => useServerConnected());
  expect(result.current).toBe(false);
  act(() => listen.mock.calls[0][0]({ status: "connected", reconnectAttempt: 0, latency: 1 }));
  expect(result.current).toBe(true);
  act(() => listen.mock.calls[0][0]({ status: "reconnecting", reconnectAttempt: 1, latency: 1 }));
  expect(result.current).toBe(false);
});
