/**
 * Architect View Page - SOTA Implementation
 * Real API integration with architecture decision management
 *
 * Features:
 * - Left panel: Decision History (collapsible, 320px)
 * - Center: Main architect discussion/decision interface
 * - Right panel: Impact Analysis + Tradeoffs (collapsible, 320px)
 * - Footer: Oracle Feed + panel toggles
 * - Responsive: Mobile (full-screen + overlays), Tablet (2-col), Desktop (3-col)
 * - Full keyboard navigation and screen reader support
 * - Decisions are files of the project; every window hears of a change (WebSocket)
 */

import React, { useCallback, useState } from "react";
import { motion } from "framer-motion";
import { SafeAnimatePresence as AnimatePresence } from "../components/ui/SafeAnimatePresence";
import { ArrowLeft, Building2, Plus } from "lucide-react";

import { AppShell } from "../components/layout";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { type KeyboardShortcut } from "../components/ui/KeyboardShortcutsHelp";
import { ToastProvider, useToast } from "../components/feedback/ToastSystem";
import { useRealtimeConnection } from "../hooks/useRealtimeConnection";
import { useConnectionMessage } from "../hooks/useConnectionMessage";
import { useLayout } from "../contexts/LayoutContext";

// Import sub-components and hooks
import {
  DecisionHistoryPanel,
  ImpactAnalysisPanel,
  ProposalForm,
  DecisionDetailView,
} from "./architect";
import { useArchitectData } from "./architect/useArchitectData";
import { useKeyboardShortcuts } from "./architect/useKeyboardShortcuts";
import { wsUrl } from "../services/api-base";

// Architect-specific keyboard shortcuts
const ARCHITECT_SHORTCUTS: KeyboardShortcut[] = [
  { key: "[", description: "Toggle History panel", category: "navigation" },
  { key: "]", description: "Toggle Impact panel", category: "navigation" },
  { key: "n", description: "New decision proposal", category: "actions" },
  { key: "a", description: "Approve selected decision", category: "actions" },
  { key: "r", description: "Refresh decisions", category: "actions" },
  { key: "Escape", description: "Close panels / Cancel", category: "general" },
  { key: "?", description: "Show keyboard shortcuts", category: "general" },
  { key: "/", description: "Focus search", category: "navigation" },
];

// ============= Main Component =============

const ArchitectView: React.FC = () => {
  const { toast } = useToast();

  // Layout management from centralized LayoutContext
  const {
    contextPanelVisible: historyPanelVisible,
    governancePanelVisible: impactPanelVisible,
    footerVisible,
    toggleContextPanel: toggleHistoryPanel,
    toggleGovernancePanel: toggleImpactPanel,
  } = useLayout();

  // Local UI state
  const [showProposalForm, setFormShown] = useState(false);
  const [openedFor, setOpenedFor] = useState("");
  const [searchFilter, setSearchFilter] = useState("");
  const [announcement, setAnnouncement] = useState("");

  // WebSocket connection
  const { connectionState, isConnected, messages, clearMessages } = useRealtimeConnection({
    url: wsUrl(),
    onOpen: () => {
      toast.success("Connected to Forge", { message: "Real-time updates enabled" });
    },
  });
  const connectionMessage = useConnectionMessage(isConnected, connectionState.lastConnected);

  // Data management with custom hook
  const {
    decisions,
    unreadable,
    notShown,
    folder,
    loadError,
    loading,
    selectedDecision,
    fetchDecisions,
    handleSelectDecision,
    handleApprove,
    handleReject,
    handlePropose,
    setSelectedDecision,
    isApproving,
  } = useArchitectData({
    isConnected,
    messages,
    clearMessages,
    toast,
  });

  // Without a list it is not known which project the text would be for, so there is no form then. One that
  // is open stays, also when the list is lost: there can be text in it.
  const setShowProposalForm = useCallback(
    (show: boolean) => {
      if (show && folder === undefined) return;
      if (folder !== undefined) setOpenedFor(folder);
      setFormShown(show);
    },
    [folder],
  );

  // Keyboard shortcuts with custom hook
  useKeyboardShortcuts({
    historyPanelVisible,
    impactPanelVisible,
    showProposalForm,
    selectedDecision,
    toggleHistoryPanel,
    toggleImpactPanel,
    setShowProposalForm,
    setSelectedDecision,
    setAnnouncement,
    handleApprove,
    fetchDecisions,
    toast,
  });

  // Wrapper for decision selection that also closes the form
  const handleSelectDecisionWrapper = (decision: Parameters<typeof handleSelectDecision>[0]) => {
    handleSelectDecision(decision);
    setShowProposalForm(false);
  };

  // The form closes once its proposal is in the list, and stays with its text when it is not
  const handleSubmitProposal: typeof handlePropose = async (proposal, forFolder) => {
    const problem = await handlePropose(proposal, forFolder);
    if (problem === null) setShowProposalForm(false);
    return problem;
  };

  const history = (
    <DecisionHistoryPanel
      decisions={decisions}
      unreadable={unreadable}
      notShown={notShown}
      loadError={loadError}
      loading={loading}
      selectedId={selectedDecision?.id || null}
      onSelect={handleSelectDecisionWrapper}
      filter={searchFilter}
      onFilterChange={setSearchFilter}
    />
  );
  // The panel is closed at first, and a list that nobody sees looks like nothing was saved
  const listInTheMiddle = !historyPanelVisible && (decisions.length > 0 || unreadable.length > 0 || loadError !== null);

  return (
    <>
      {/* Screen reader announcements */}
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </div>

      <AppShell
        // Page identity
        title="Architecture Decisions"
        icon={<Building2 className="w-6 h-6" />}
        badge={`${decisions.filter(d => d.status === 'proposed').length} Pending`}

        // Left Panel - History
        leftPanel={history}
        showLeftPanel={historyPanelVisible}
        leftPanelTitle="Decision History"

        // Right Panel - Impact Analysis
        rightPanel={
          <ErrorBoundary fallbackMessage="Impact panel error">
            <ImpactAnalysisPanel
              decision={selectedDecision}
            />
          </ErrorBoundary>
        }
        showRightPanel={impactPanelVisible}
        rightPanelTitle="Impact Analysis"

        // Footer
        showFooter={footerVisible}
        sessionName="architect"
        isConnected={isConnected}
        oracleMessages={connectionMessage}
        onToggleContext={toggleHistoryPanel}
        onToggleGovernance={toggleImpactPanel}
        contextVisible={historyPanelVisible}
        governanceVisible={impactPanelVisible}

        // Keyboard shortcuts
        customShortcuts={ARCHITECT_SHORTCUTS}

        className="h-screen"
        data-testid="architect-view-container"
      >
        {/* Main Content */}
        <div className="w-full max-w-4xl mx-auto px-6 py-8">
          {selectedDecision && !showProposalForm && (
            <div className="flex flex-wrap justify-between gap-3 mb-4">
              <button
                onClick={() => setSelectedDecision(null)}
                className="px-3 py-2 text-sm text-gray-400 hover:text-gray-200 inline-flex items-center gap-2"
                data-testid="decision-back-btn"
              >
                <ArrowLeft className="w-4 h-4" />
                Back
              </button>
              <button
                onClick={() => {
                  setShowProposalForm(true);
                  setSelectedDecision(null);
                }}
                className="px-3 py-2 text-sm bg-gray-800 hover:bg-gray-700 text-gray-200 rounded-lg inline-flex items-center gap-2"
                data-testid="decision-new-btn"
              >
                <Plus className="w-4 h-4" />
                New Proposal
              </button>
            </div>
          )}
          <AnimatePresence mode="wait">
            {showProposalForm ? (
              <ProposalForm
                key="proposal-form"
                onCancel={() => setShowProposalForm(false)}
                folder={folder ?? openedFor}
                onSubmit={handleSubmitProposal}
              />
            ) : selectedDecision ? (
              <DecisionDetailView
                key={selectedDecision.id}
                decision={selectedDecision}
                onApprove={handleApprove}
                onReject={handleReject}
                isApproving={isApproving}
              />
            ) : listInTheMiddle ? (
              <motion.div key="list" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="w-full" data-testid="decision-list-main">
                <div className="flex justify-end mb-4">
                  <button
                    onClick={() => setShowProposalForm(true)}
                    disabled={folder === undefined}
                    className="px-4 py-2 bg-purple-500 hover:bg-purple-600 disabled:bg-gray-700 text-white rounded-lg font-medium transition-all inline-flex items-center gap-2"
                  >
                    <Plus className="w-5 h-5" />
                    Create New Proposal
                  </button>
                </div>
                {history}
              </motion.div>
            ) : (
              <motion.div
                key="empty-state"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="text-center py-16 w-full"
              >
                <Building2 className="w-16 h-16 mx-auto text-gray-700 mb-4" />
                <h2 className="text-2xl font-bold text-gray-400 mb-2 break-words">
                  Architecture Decision Records
                </h2>
                <p className="text-gray-500 mb-6 mx-auto break-words" style={{ maxWidth: '28rem' }}>
                  Select a decision from the history panel or create a new proposal
                  to start making architecture decisions.
                </p>
                <button
                  onClick={() => setShowProposalForm(true)}
                  disabled={folder === undefined}
                  className="px-6 py-3 bg-purple-500 hover:bg-purple-600 disabled:bg-gray-700
                             text-white rounded-lg font-medium transition-all inline-flex items-center gap-2"
                >
                  <Plus className="w-5 h-5" />
                  Create New Proposal
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </AppShell>
    </>
  );
};

// Wrap with providers
const ArchitectPage: React.FC = () => {
  return (
    <ToastProvider>
      <ArchitectView />
    </ToastProvider>
  );
};

export default ArchitectPage;
