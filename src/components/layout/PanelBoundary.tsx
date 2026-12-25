import React, { useEffect, useRef, useState } from "react";
import { ErrorBoundary } from "../ErrorBoundary";
import { wsManager } from "../../services/ws-manager";

/**
 * A panel shows files that people and other programs write. When it cannot show one, only the panel
 * says so: the menu, the project switcher and the page stay. It tries again by itself when another
 * project is opened or the governance state changes. NEXUS: GoPMO 1.18.7.7.23.
 */
export const PanelBoundary: React.FC<{ name: string; children: React.ReactNode }> = ({ name, children }) => {
  const [attempt, setAttempt] = useState(0);
  const failed = useRef(false);

  useEffect(() => {
    const tryAgain = () => {
      if (!failed.current) return;
      failed.current = false;
      setAttempt((n) => n + 1);
    };
    const unsubs = ["runspace.activated", "governance.update"].map((type) => wsManager.subscribe(type, tryAgain));
    return () => unsubs.forEach((unsub) => unsub());
  }, []);

  return (
    <ErrorBoundary
      key={attempt}
      variant="panel"
      fallbackMessage={`${name}: this panel cannot be shown`}
      onError={() => {
        failed.current = true;
      }}
    >
      {children}
    </ErrorBoundary>
  );
};
