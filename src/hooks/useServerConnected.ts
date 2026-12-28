/**
 * Whether this window has its connection to the server. Not the same as "something could not be read": the
 * server is there when it answers that a file of the project is wrong. NEXUS: GoPMO 1.18.7.7.47.
 */
import { useEffect, useState } from "react";
import { wsManager } from "../services/ws-manager";

export function useServerConnected(): boolean {
  const [connected, setConnected] = useState(() => wsManager.getState().status === "connected");
  useEffect(() => wsManager.onStateChange((now) => setConnected(now.status === "connected")), []);
  return connected;
}
