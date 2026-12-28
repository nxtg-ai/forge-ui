/**
 * NXTG-Forge Integrated Application
 * Full UI-Backend Integration with Real-time Updates
 */

import React, { useState, useCallback } from "react";
import {
  Building2,
  Shield,
  Database,
} from "lucide-react";
import {
  useForgeIntegration,
} from "./hooks/useForgeIntegration";
import { apiClient } from "./services/api-client";
import { apiFetch } from "./utils/api-fetch";
import type {
  AutomationLevel,
  EngagementMode,
  Architect,
  Command,
  VisionData,
} from "./components/types";
import { useProjects, type CreatedProject } from "./hooks/useProjects";
import { visionFromSteps } from "./components/project-vision";
import { useToast } from "./components/feedback/ToastSystem";
import { EngagementProvider } from "./contexts/EngagementContext";
import { LayoutProvider } from "./contexts/LayoutContext";
import { logger } from "./utils/browser-logger";
import { AppContent } from "./components/AppContent";

// Loading component
const LoadingOverlay: React.FC<{ message?: string }> = ({
  message = "Connecting to Forge backend...",
}) => (
  <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50">
    <div className="bg-gray-900 border border-gray-700 rounded-lg p-8 max-w-md">
      <div className="flex items-center space-x-4">
        <div className="animate-spin h-8 w-8 border-4 border-blue-500 border-t-transparent rounded-full" />
        <div>
          <h3 className="text-lg font-semibold text-white">
            Initializing Forge
          </h3>
          <p className="text-sm text-gray-400 mt-1">{message}</p>
        </div>
      </div>
    </div>
  </div>
);

// Main integrated app component
function IntegratedApp() {
  // Use integrated hooks for backend connection
  const forge = useForgeIntegration();

  // Local state management
  const [currentView, setCurrentView] = useState<
    | "vision-capture"
    | "mcp-selection"
    | "dashboard"
    | "architect"
    | "architect-demo"
    | "command"
    | "vision-display"
    | "yolo"
    | "terminal"
    | "infinity-terminal"
    | "marketing"
  >("dashboard");
  const [selectedArchitect, setSelectedArchitect] = useState<Architect | null>(
    null,
  );
  const [capturedVision, setCapturedVision] = useState<VisionData | null>(null);
  const [mcpSuggestions, setMcpSuggestions] = useState<Record<string, unknown> | null>(null);
  const [loadingMcpSuggestions, setLoadingMcpSuggestions] = useState(false);

  // The projects, and the one that the five steps after "New Project" are for
  const projects = useProjects();
  const { toast } = useToast();
  const [showNewProject, setShowNewProject] = useState(false);
  const [stepsFor, setStepsFor] = useState<CreatedProject["project"] | null>(null);
  const [showProjectsManagement, setShowProjectsManagement] = useState(false);
  const [showChangelog, setShowChangelog] = useState(false);
  const [feedbackModalOpen, setFeedbackModalOpen] = useState(false);

  // Handle vision capture
  const handleVisionCapture = useCallback(
    async (visionData: VisionData) => {
      // Saved only while the project that the steps are for is the open one, and has no vision by then. Not
      // saved means that the steps stay on screen with the reason, so this rejects before anything else.
      const saved = await apiClient.put("/vision", { ...visionFromSteps(visionData), forFolder: stepsFor?.path, onlyIfNone: true });
      if (!saved.success) throw new Error(saved.error || "The vision was not saved");
      setCapturedVision(visionData);

      // Fetch MCP suggestions
      setLoadingMcpSuggestions(true);
      try {
        const response = await apiFetch(
          `/api/mcp/suggestions`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ vision: visionData }),
          },
        );
        const result = await response.json();

        if (result.success) {
          setMcpSuggestions(result.data);
          setCurrentView("mcp-selection");
        } else {
          logger.error("Failed to get MCP suggestions:", result.error);
          setCurrentView("dashboard");
        }
      } catch (error) {
        logger.error("Error fetching MCP suggestions:", error);
        setCurrentView("dashboard");
      } finally {
        setLoadingMcpSuggestions(false);
      }
    },
    [stepsFor],
  );

  // Handle MCP selection completion
  const handleMcpSelectionComplete = useCallback(
    async (selectedIds: string[]) => {
      logger.debug("Selected MCP servers:", selectedIds);

      try {
        // Send selected MCPs to backend for configuration
        const response = await apiFetch(
          `/api/mcp/configure`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ selectedServers: selectedIds }),
          },
        );
        const result = await response.json();

        if (result.success) {
          logger.debug("MCP configuration generated:", result.data);
        }
      } catch (error) {
        logger.error("Error configuring MCPs:", error);
      }

      // Navigate to dashboard
      setCurrentView("dashboard");
    },
    [],
  );

  // Handle MCP selection skip
  const handleMcpSkip = useCallback(() => {
    logger.debug("User skipped MCP selection");
    setCurrentView("dashboard");
  }, []);

  // Handle command execution
  const handleCommandExecution = useCallback(
    async (command: Command) => {
      return await forge.commandExecution.executeCommand(command);
    },
    [forge.commandExecution],
  );

  // Handle architecture decision approval
  const handleDecisionApproval = useCallback(
    async (decisionId: string) => {
      return await forge.architectureDecisions.approveDecision(decisionId);
    },
    [forge.architectureDecisions],
  );

  // YOLO mode will be managed via EngagementContext now
  const handleYoloModeToggle = useCallback((_active: boolean) => {
    logger.warn("handleYoloModeToggle is deprecated. Use EngagementContext instead.");
  }, []);

  // Handle a switch to another project. The steps are for the project that was open, so they end.
  const handleRunspaceSwitch = useCallback(
    async (runspaceId: string) => {
      try {
        await projects.switchTo(runspaceId);
        // Back to the project that the steps are for, after another window opened a different one: the
        // answers stay, now they can be saved.
        if (runspaceId === stepsFor?.id) return;
        setStepsFor(null);
        setCurrentView((view) => (view === "vision-capture" || view === "mcp-selection" ? "dashboard" : view));
      } catch (error) {
        toast.error("Failed to open project", { message: error instanceof Error ? error.message : "Unknown error", duration: 5000 });
      }
    },
    [projects.switchTo, stepsFor, toast],
  );

  // "New Project": the form first, and the five steps only for a project without a vision of its own
  const handleNewProject = useCallback(() => {
    setShowProjectsManagement(false);
    setShowNewProject(true);
  }, []);
  const handleProjectCreated = useCallback(({ project, needsVision }: CreatedProject) => {
    setShowNewProject(false);
    setStepsFor(needsVision ? project : null);
    setCurrentView(needsVision ? "vision-capture" : "dashboard");
  }, []);
  const handleVisionLater = useCallback(() => {
    setStepsFor(null);
    setCurrentView("dashboard");
  }, []);

  // Handle manage projects
  const handleManageProjects = useCallback(() => {
    setShowProjectsManagement(true);
  }, []);

  // Engagement mode changes now handled by EngagementContext
  const handleModeChange = useCallback(
    (_mode: EngagementMode) => {
      logger.warn("handleModeChange called - consider using EngagementContext.setMode directly");
    },
    [],
  );

  // Architecture discussion handlers
  const architects: Architect[] = [
    {
      id: "lead-architect",
      name: "Lead Architect",
      role: "System Architecture & Integration",
      avatar: <Building2 className="w-5 h-5" />,
      status: "available",
      expertise: ["system-design", "scalability", "integration"],
      currentFocus: "Analyzing system boundaries",
    },
    {
      id: "security-architect",
      name: "Security Architect",
      role: "Security & Compliance",
      avatar: <Shield className="w-5 h-5" />,
      status: "available",
      expertise: ["security", "compliance", "encryption"],
      currentFocus: "Reviewing authentication flow",
    },
    {
      id: "data-architect",
      name: "Data Architect",
      role: "Data Flow & Storage",
      avatar: <Database className="w-5 h-5" />,
      status: "busy",
      expertise: ["database", "caching", "data-flow"],
      currentFocus: "Optimizing query patterns",
    },
  ];

  // Once when the state is there, then when the mode changes. A new function on each render sent it after
  // every answer of the server, which answered again: 120 to 280 a second, each one a save.
  const stateIsThere = Boolean(forge.projectState.projectState);
  const sendMode = useCallback((mode: EngagementMode, automation: AutomationLevel) => {
    if (stateIsThere) apiClient.sendWSMessage("state.update", { engagementMode: mode, automationLevel: automation });
  }, [stateIsThere]);

  // Show loading state
  if (forge.isLoading) {
    return <LoadingOverlay />;
  }

  return (
    <LayoutProvider>
      <EngagementProvider
        onModeChange={sendMode}
      >
        <AppContent
        currentView={currentView}
        setCurrentView={(view: string) => setCurrentView(view as typeof currentView)}
        selectedArchitect={selectedArchitect}
        setSelectedArchitect={setSelectedArchitect}
        capturedVision={capturedVision}
        setCapturedVision={setCapturedVision}
        mcpSuggestions={mcpSuggestions}
        setMcpSuggestions={setMcpSuggestions}
        loadingMcpSuggestions={loadingMcpSuggestions}
        setLoadingMcpSuggestions={setLoadingMcpSuggestions}
        runspaces={projects.projects}
        activeRunspace={projects.activeProject}
        loadingRunspaces={projects.loading}
        showProjectsManagement={showProjectsManagement}
        setShowProjectsManagement={setShowProjectsManagement}
        handleVisionCapture={handleVisionCapture}
        handleMcpSelectionComplete={handleMcpSelectionComplete}
        handleMcpSkip={handleMcpSkip}
        handleCommandExecution={handleCommandExecution}
        handleDecisionApproval={handleDecisionApproval}
        handleYoloModeToggle={handleYoloModeToggle}
        handleRunspaceSwitch={handleRunspaceSwitch}
        handleNewProject={handleNewProject}
        handleManageProjects={handleManageProjects}
        handleRunspaceStart={projects.start}
        handleRunspaceStop={projects.stop}
        handleRunspaceDelete={projects.remove}
        loadRunspaces={projects.reload}
        openFolder={projects.openFolder}
        openFolderListed={projects.openFolderListed}
        openFolderGone={projects.openFolderGone}
        openName={projects.openName}
        showNewProject={showNewProject}
        setShowNewProject={setShowNewProject}
        handleProjectCreate={projects.create}
        handleProjectCreated={handleProjectCreated}
        handleVisionLater={handleVisionLater}
        stepsFor={stepsFor}
        handleModeChange={handleModeChange}
        architects={architects}
        forge={forge}
        showChangelog={showChangelog}
        setShowChangelog={setShowChangelog}
        feedbackModalOpen={feedbackModalOpen}
        setFeedbackModalOpen={setFeedbackModalOpen}
        />
      </EngagementProvider>
    </LayoutProvider>
  );
}

export default IntegratedApp;
