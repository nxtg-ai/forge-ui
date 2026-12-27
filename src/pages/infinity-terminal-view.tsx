/**
 * Infinity Terminal View Page
 * Full-screen persistent terminal with Governance HUD
 *
 * Features:
 * - Persistent sessions via Zellij + ttyd
 * - Multi-device access
 * - Responsive layout (mobile/tablet/desktop)
 * - Integrated Governance HUD
 * - Unified AppShell layout integration
 */

import React, { useState, useCallback, useEffect, useMemo } from "react";
import { motion } from "framer-motion";
import { SafeAnimatePresence as AnimatePresence } from "../components/ui/SafeAnimatePresence";
import {
  Terminal,
  X,
  Keyboard,
  Infinity as InfinityIcon,
  RefreshCw,
  Maximize2,
  Minimize2,
  LayoutDashboard,
} from "lucide-react";

import {
  InfinityTerminal,
  SessionRestoreModal,
  ConnectionBadge,
} from "../components/infinity-terminal";
import type { SessionState } from "../components/infinity-terminal/InfinityTerminal";
import { useConnectionMessage } from "../hooks/useConnectionMessage";
import { GovernanceHUD } from "../components/governance";
import { ContextWindowHUD } from "../components/terminal";
import { useToast } from "../components/feedback/ToastSystem";
import { AppShell } from "../components/layout";
import { useLayout } from "../contexts/LayoutContext";
import type { KeyboardShortcut } from "../components/ui/KeyboardShortcutsHelp";
import { folderName } from "../hooks/useProjects";

// Check for a stored session of this project
function getLastSession(folder: string) {
  try {
    const stored = localStorage.getItem("infinity-terminal-sessions");
    if (!stored) return null;
    const sessions = JSON.parse(stored).filter((s: { projectRoot?: string }) => s.projectRoot === folder);
    return sessions.length > 0 ? sessions[sessions.length - 1] : null;
  } catch {
    return null;
  }
}

interface InfinityTerminalViewProps {
  onNavigate?: (viewId: string) => void;
  /** The open project, and its folder. */
  projectId?: string;
  folder?: string;
}

const InfinityTerminalView: React.FC<InfinityTerminalViewProps> = ({ onNavigate, projectId, folder = "" }) => {
  const { toast } = useToast();

  // Use centralized layout context for panel state
  const {
    contextPanelVisible,
    governancePanelVisible,
    footerVisible,
    toggleContextPanel,
    toggleGovernancePanel,
    layout,
  } = useLayout();

  const [showRestoreModal, setShowRestoreModal] = useState(false);
  const [lastSession, setLastSession] =
    useState<ReturnType<typeof getLastSession>>(null);
  const [sessionRestored, setSessionRestored] = useState(false);

  // Terminal control state (exposed from InfinityTerminal)
  const [terminalState, setTerminalState] = useState<SessionState | null>(null);
  const [reconnectFn, setReconnectFn] = useState<(() => void) | null>(null);
  const [isTerminalExpanded, setIsTerminalExpanded] = useState(false);

  const terminalConnected = terminalState?.connected === true;
  const connectionMessage = useConnectionMessage(terminalConnected);

  // Check for previous session on mount
  useEffect(() => {
    const session = getLastSession(folder);
    if (session && !sessionRestored) {
      setLastSession(session);
      setShowRestoreModal(true);
    }
  }, [sessionRestored, folder]);

  const handleSessionRestore = useCallback(
    (sessionId: string) => {
      toast.success(`Session restored: ${sessionId}`);
      setSessionRestored(true);
    },
    [toast],
  );

  const handleConnectionChange = useCallback(
    (connected: boolean) => {
      if (connected) {
        toast.success("Connected to persistent session");
      }
    },
    [toast],
  );

  const handleRestoreClick = useCallback(() => {
    setShowRestoreModal(false);
    setSessionRestored(true);
  }, []);

  const handleNewSession = useCallback(() => {
    setShowRestoreModal(false);
    setSessionRestored(true);
    localStorage.removeItem("infinity-terminal-sessions");
  }, []);

  // Stable callback for reconnect ref
  const handleReconnectRef = useCallback((fn: () => void) => {
    setReconnectFn(() => fn);
  }, []);

  // Terminal-specific keyboard shortcuts (memoized to prevent re-renders)
  const terminalShortcuts: KeyboardShortcut[] = useMemo(() => [
    { key: "Ctrl+C", description: "Cancel command", category: "terminal" },
    { key: "Ctrl+L", description: "Clear terminal", category: "terminal" },
    { key: "Ctrl+O D", description: "Detach session (Zellij)", category: "terminal" },
    { key: "Alt+H/J/K/L", description: "Navigate panes (Zellij)", category: "terminal" },
    { key: "Ctrl+P N", description: "New pane (Zellij)", category: "terminal" },
    { key: "Ctrl+P X", description: "Close pane (Zellij)", category: "terminal" },
    { key: "↑ / ↓", description: "Command history", category: "terminal" },
  ], []);

  // Terminal header actions (connection status, controls)
  const terminalActions = (
    <>
      {/* Navigation back to dashboard */}
      {onNavigate && (
        <button
          onClick={() => onNavigate("dashboard")}
          className="flex items-center gap-1.5 px-2 py-1.5 hover:bg-gray-800 rounded transition-all text-gray-400 hover:text-white text-xs"
          title="Back to Dashboard"
        >
          <LayoutDashboard className="w-4 h-4" />
          <span className="hidden sm:inline">Dashboard</span>
        </button>
      )}

      <div className="w-px h-5 bg-gray-700" />

      {/* Connection Status */}
      {terminalState && <ConnectionBadge state={terminalState} />}

      {/* Reconnect Button */}
      <button
        onClick={() => reconnectFn?.()}
        className="p-1.5 hover:bg-gray-800 rounded transition-all"
        title="Reconnect"
        disabled={terminalState?.connecting}
      >
        <RefreshCw
          className={`w-4 h-4 text-gray-400 ${terminalState?.connecting ? "animate-spin" : ""}`}
        />
      </button>

      {/* Expand/Collapse */}
      <button
        onClick={() => setIsTerminalExpanded(!isTerminalExpanded)}
        className="p-1.5 hover:bg-gray-800 rounded transition-all"
        title={isTerminalExpanded ? "Minimize" : "Maximize"}
      >
        {isTerminalExpanded ? (
          <Minimize2 className="w-4 h-4 text-gray-400" />
        ) : (
          <Maximize2 className="w-4 h-4 text-gray-400" />
        )}
      </button>
    </>
  );

  // Left Panel Content - Memory & Context
  const leftPanelContent = (
    <div className="h-full p-2 overflow-y-auto">
      <ContextWindowHUD className="h-full" />
    </div>
  );

  // Right Panel Content - Governance HUD. AppShell keeps an error of a panel inside the panel.
  const rightPanelContent = (
    <div className="h-full p-2 overflow-y-auto">
      <GovernanceHUD />
    </div>
  );

  return (
    <>
      <AppShell
        // Page identity
        title="Infinity Terminal"
        icon={
          <div className="relative">
            <Terminal className="w-6 h-6" />
            <InfinityIcon className="w-3 h-3 text-cyan-400 absolute -bottom-1 -right-1" />
          </div>
        }
        badge="Persistent"
        // Header actions
        headerActions={terminalActions}
        // Left panel configuration - proportional to viewport
        leftPanel={leftPanelContent}
        showLeftPanel={contextPanelVisible}
        leftPanelTitle="Memory & Context"
        // Right panel configuration
        rightPanel={rightPanelContent}
        showRightPanel={governancePanelVisible}
        rightPanelTitle="Governance HUD"
        // Footer configuration
        showFooter={footerVisible}
        sessionName={terminalState?.sessionName || "No session"}
        isConnected={terminalConnected}
        oracleMessages={connectionMessage}
        onToggleContext={toggleContextPanel}
        onToggleGovernance={toggleGovernancePanel}
        contextVisible={contextPanelVisible}
        governanceVisible={governancePanelVisible}
        // Keyboard shortcuts
        customShortcuts={terminalShortcuts}
      >
        {/* Terminal Content */}
        <div className="flex-1 min-h-0 bg-black flex flex-col" data-testid="infinity-terminal-view">
          {terminalState?.projectRoot && (
            <div className="px-3 py-1 text-xs text-gray-400 border-b border-gray-800" data-testid="terminal-folder">
              <p className="truncate" title={terminalState.projectRoot}>
                Shell of <strong className="text-gray-200">{folderName(terminalState.projectRoot)}</strong>, opened in{" "}
                <span className="font-mono">{terminalState.projectRoot}</span>
              </p>
              {terminalState.wentOn && (
                <p className="text-green-400">
                  The command that ran here went on while you were away.{terminalState.wentOn === "ended" && " It has ended."}
                </p>
              )}
            </div>
          )}
          {/* One shell for each project: another folder is another terminal, never the old connection. */}
          <InfinityTerminal
            key={folder}
            projectName={folderName(folder) || "project"}
            projectId={projectId}
            folder={folder}
            layout="default"
            onSessionRestore={handleSessionRestore}
            onConnectionChange={handleConnectionChange}
            className="flex-1 min-h-0"
            showHeader={false}
            isExpanded={isTerminalExpanded}
            onExpandedChange={setIsTerminalExpanded}
            onReconnectRef={handleReconnectRef}
            onSessionStateChange={setTerminalState}
          />
        </div>
      </AppShell>

      {/* Session Restore Modal */}
      {showRestoreModal && lastSession && (
        <SessionRestoreModal
          session={lastSession}
          onRestore={handleRestoreClick}
          onNewSession={handleNewSession}
          onClose={() => setShowRestoreModal(false)}
        />
      )}
    </>
  );
};

export default InfinityTerminalView;
