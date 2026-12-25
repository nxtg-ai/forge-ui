import { useEffect, useState } from "react";
import type { OracleMessage } from "../components/infinity-terminal/OracleFeedMarquee";

/**
 * The one line that a page's footer knows: since when there is a connection to the server, or that there
 * is none. A connection is older than the page that shows it, so `opened` says when it began.
 */
export function useConnectionMessage(isConnected: boolean, opened?: Date): OracleMessage[] {
  const [seen, setSeen] = useState(() => new Date());
  useEffect(() => setSeen(new Date()), [isConnected]);
  const since = (isConnected && opened) || seen;
  return [
    {
      id: "connection",
      type: isConnected ? "info" : "warning",
      message: isConnected ? `Connected since ${since.toLocaleTimeString()}` : "No connection to the server",
      timestamp: since,
    },
  ];
}
