import { useEffect, useState } from "react";
import type { OracleMessage } from "../components/infinity-terminal/OracleFeedMarquee";

/** The one line that a page's footer knows: since when there is a connection to the server, or that there is none. */
export function useConnectionMessage(isConnected: boolean): OracleMessage[] {
  const [since, setSince] = useState(() => new Date());
  useEffect(() => setSince(new Date()), [isConnected]);
  return [
    {
      id: "connection",
      type: isConnected ? "info" : "warning",
      message: isConnected ? `Connected since ${since.toLocaleTimeString()}` : "No connection to the server",
      timestamp: since,
    },
  ];
}
