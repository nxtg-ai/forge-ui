/**
 * The windows of the dashboard that are open, whatever page they show, and when the last one went.
 * A window that is gone without a goodbye (the network, a sleeping device) does not answer a ping
 * and is ended, so it does not count for ever. NEXUS: GoPMO 1.18.7.7.33.
 */
import type { WebSocket } from "ws";

export function openWindows(pingEveryMs = 30_000) {
  const open = new Set<WebSocket>();
  const silent = new Set<WebSocket>();
  let last = 0;
  const timer = setInterval(() => {
    for (const window of open) {
      if (silent.has(window)) {
        window.terminate();
      } else {
        silent.add(window);
        window.ping();
      }
    }
  }, pingEveryMs);
  timer.unref();
  return {
    add(window: WebSocket): void {
      open.add(window);
      window.on("pong", () => silent.delete(window));
      window.on("close", () => {
        silent.delete(window);
        if (open.delete(window)) last = Date.now();
      });
    },
    /** When a window was open last: now, while one is. 0 when there was none. */
    last: (): number => (open.size > 0 ? Date.now() : last),
    stop: (): void => clearInterval(timer),
  };
}
