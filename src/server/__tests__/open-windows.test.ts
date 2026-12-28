// @vitest-environment node
/** NEXUS: GoPMO 1.18.7.7.33. */
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";
import { openWindows } from "../open-windows";

const window = (answers: boolean) => {
  const one = new EventEmitter() as EventEmitter & { ping: () => void; terminate: () => void };
  one.ping = () => void (answers && one.emit("pong"));
  one.terminate = vi.fn(() => void one.emit("close"));
  return one;
};
beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
afterEach(() => void vi.useRealTimers());

it("says when the last window went, and ends one that does not answer", () => {
  const windows = openWindows(30_000);
  expect(windows.last()).toBe(0);
  const [here, lost] = [window(true), window(false)];
  windows.add(here as unknown as WebSocket);
  windows.add(lost as unknown as WebSocket);
  vi.advanceTimersByTime(60_000);
  expect(lost.terminate).toHaveBeenCalledTimes(1);
  expect(here.terminate).not.toHaveBeenCalled();
  expect(windows.last()).toBe(Date.now());
  here.emit("close");
  const gone = Date.now();
  vi.advanceTimersByTime(50_000);
  expect(windows.last()).toBe(gone);
  windows.stop();
});
