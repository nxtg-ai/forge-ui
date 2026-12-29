import React, { Suspense, lazy } from "react";
import { BetaFeedback, BetaBanner, Changelog } from "./feedback";
import { useEngagement } from "../contexts/EngagementContext";
import { AppHeader } from "./layout";
import type {
  EngagementMode,
  Architect,
  Command,
  AutomationLevel,
  AgentActivity,
  VisionData,
  ProjectState,
  YoloStatistics,
  AutomatedAction,
} from "./types";
import type { Runspace } from "../core/runspace";
import type { CreatedProject, NewProject } from "../hooks/useProjects";
import type { useForgeIntegration } from "../hooks/useForgeIntegration";
import { useServerConnected } from "../hooks/useServerConnected";

// Lazy load view-specific components for better initial load performance
const DashboardLive = lazy(() => import("../pages/dashboard-live"));
const VisionPage = lazy(() => import("../pages/vision-view"));
const ArchitectPage = lazy(() => import("../pages/architect-view"));
const ArchitectDemo = lazy(() => import("../pages/architect-demo"));
const CommandPage = lazy(() => import("../pages/command-view"));
const LandingPage = lazy(() => import("../pages/marketing/LandingPage"));
const TerminalView = lazy(() => import("../pages/terminal-view"));
const InfinityTerminalView = lazy(() => import("../pages/infinity-terminal-view"));
const StepsForProject = lazy(() => import("./VisionCapture").then(m => ({ default: m.StepsForProject })));
const ProjectsManagement = lazy(() => import("./ProjectsManagement").then(m => ({ default: m.ProjectsManagement })));
const NewProjectDialog = lazy(() => import("./NewProjectDialog").then(m => ({ default: m.NewProjectDialog })));
const MCPSelectionView = lazy(() => import("./onboarding/MCPSelectionView").then(m => ({ default: m.MCPSelectionView })));
const YoloModeWithEngagement = lazy(() => import("./AppWizard").then(m => ({ default: m.YoloModeWithEngagement })));

// Lazy load fallback component
const LazyLoadFallback: React.FC = () => (
  <div className="flex items-center justify-center min-h-screen">
    <div className="text-center">
      <div className="animate-spin h-12 w-12 border-4 border-purple-500 border-t-transparent rounded-full mx-auto mb-4" />
      <p className="text-gray-400">Loading page...</p>
    </div>
  </div>
);

/** Floating overlay with what the forge integration could not load, and whether the connection is the reason. */
export const ErrorDisplay: React.FC<{ errors: string[]; connected: boolean; onRetry: () => void }> = ({ errors, connected, onRetry }) => {
  if (errors.length === 0) return null;

  return (
    <div className="fixed bottom-4 right-4 left-4 sm:left-auto max-w-md z-50" data-testid="error-display">
      <div className="bg-gray-950 border border-red-500/50 rounded-lg p-4">
        <h4 className="text-red-400 font-semibold mb-2">{connected ? "Something could not be read" : "No connection to the server"}</h4>
        {errors.map((error, idx) => (
          <p key={idx} className="text-sm text-red-300/80 break-words">
            {error}
          </p>
        ))}
        <button type="button" onClick={onRetry} className="mt-3 text-sm text-red-300 underline hover:text-red-200">
          Try again
        </button>
      </div>
    </div>
  );
};

// Props interface for AppContent
export interface AppContentProps {
  currentView: string;
  setCurrentView: (view: string) => void;
  selectedArchitect: Architect | null;
  setSelectedArchitect: (architect: Architect | null) => void;
  capturedVision: VisionData | null;
  setCapturedVision: (vision: VisionData | null) => void;
  mcpSuggestions: Record<string, unknown> | null;
  setMcpSuggestions: (suggestions: Record<string, unknown> | null) => void;
  loadingMcpSuggestions: boolean;
  setLoadingMcpSuggestions: (loading: boolean) => void;
  runspaces: Runspace[];
  activeRunspace: Runspace | null;
  loadingRunspaces: boolean;
  showProjectsManagement: boolean;
  setShowProjectsManagement: (show: boolean) => void;
  handleVisionCapture: (vision: VisionData) => Promise<void>;
  handleMcpSelectionComplete: (selectedIds: string[]) => Promise<void>;
  handleMcpSkip: () => void;
  handleCommandExecution: (command: Command) => Promise<boolean>;
  handleDecisionApproval: (decisionId: string) => Promise<boolean>;
  handleYoloModeToggle: (active: boolean) => void;
  handleRunspaceSwitch: (runspaceId: string) => Promise<void>;
  handleNewProject: () => void;
  handleManageProjects: () => void;
  handleRunspaceStart: (runspaceId: string) => Promise<void>;
  handleRunspaceStop: (runspaceId: string) => Promise<void>;
  handleRunspaceDelete: (runspaceId: string) => Promise<void>;
  loadRunspaces: () => Promise<void>;
  /** The folder that is open now, also when it is not in the list. */
  openFolder: string;
  openFolderListed: boolean;
  openFolderGone: boolean;
  openName: string;
  showNewProject: boolean;
  setShowNewProject: (show: boolean) => void;
  handleProjectCreate: (project: NewProject) => Promise<CreatedProject>;
  handleProjectCreated: (created: CreatedProject) => void;
  handleVisionLater: () => void;
  /** The project that the five steps are for. */
  stepsFor: { id: string; displayName: string } | null;
  handleModeChange: (mode: EngagementMode) => void;
  architects: Architect[];
  forge: ReturnType<typeof useForgeIntegration>;
  showChangelog: boolean;
  setShowChangelog: (show: boolean) => void;
  feedbackModalOpen: boolean;
  setFeedbackModalOpen: (open: boolean) => void;
}

/** Root shell that renders the correct page view and all persistent overlays based on the active route.
 * @param props - {@link AppContentProps}
 */
export const AppContent: React.FC<AppContentProps> = (props) => {
  const {
    currentView,
    setCurrentView,
    handleRunspaceSwitch,
    handleNewProject,
    handleManageProjects,
    handleVisionCapture,
    handleMcpSelectionComplete,
    handleMcpSkip,
    handleCommandExecution,
    handleYoloModeToggle,
    handleModeChange,
    architects,
    forge,
    activeRunspace,
    runspaces,
    capturedVision,
    mcpSuggestions,
    loadingMcpSuggestions,
    showProjectsManagement,
    handleRunspaceStart,
    handleRunspaceStop,
    handleRunspaceDelete,
    loadRunspaces,
    showChangelog,
    setShowChangelog,
    feedbackModalOpen,
    setFeedbackModalOpen,
  } = props;

  // Use engagement context
  const { mode: engagementMode, automationLevel, setAutomationLevel } = useEngagement();

  // Get data from hooks with safe defaults
  const { agentActivities } = forge;
  const serverConnected = useServerConnected();
  const activities = agentActivities.activities || [];

  return (
    <div
      data-testid="app-container"
      className="flex flex-col min-h-screen bg-black text-white"
    >
      {/* Beta Banner */}
      {currentView !== "marketing" && (
        <BetaBanner onFeedbackClick={() => setFeedbackModalOpen(true)} />
      )}

      {/* Unified Navigation Header - hidden on marketing view only */}
      {currentView !== "marketing" && (
        <AppHeader
          currentView={currentView}
          onNavigate={(viewId) => setCurrentView(viewId)}
          currentRunspace={activeRunspace}
          runspaces={runspaces}
          onRunspaceSwitch={handleRunspaceSwitch}
          onNewProject={handleNewProject}
          onManageProjects={handleManageProjects}
          showNavigation={true}
          showProjectSwitcher={true}
          showConnectionStatus={true}
          showEngagementSelector={true}
          isConnected={serverConnected}
          onFeedbackClick={() => setFeedbackModalOpen(true)}
          onChangelogClick={() => setShowChangelog(true)}
        />
      )}

      {props.openFolderGone && (
        <div role="alert" data-testid="open-folder-gone" className="px-4 py-2 bg-red-500/10 border-b border-red-500/30 text-sm text-red-300 break-words">
          The folder of <strong>{props.openName}</strong> is not there any more: {props.openFolder}. Nothing is saved in it until it is back.
          {" "}If you moved it, {props.openFolderListed && "delete the project from the list and "}add it from its new place.
        </div>
      )}

      {/* Main Content - constrained width for non-panel views */}
      <main className={`flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8 ${
        ["infinity-terminal", "marketing", "dashboard", "vision-display", "command", "architect"].includes(currentView) ? "hidden" : ""
      }`}>
        {/* Vision Capture View */}
        {currentView === "vision-capture" && (
          <Suspense fallback={<LazyLoadFallback />}>
            <StepsForProject project={props.stepsFor} onVisionSubmit={handleVisionCapture} onLater={props.handleVisionLater} />
          </Suspense>
        )}

        {/* MCP Selection View */}
        {currentView === "mcp-selection" && mcpSuggestions && 'essential' in mcpSuggestions && (
          <Suspense fallback={<LazyLoadFallback />}>
            <MCPSelectionView
              suggestions={mcpSuggestions as unknown as import('../orchestration/mcp-suggestion-engine').MCPSuggestion}
              onSelectionComplete={handleMcpSelectionComplete}
              onSkip={handleMcpSkip}
            />
          </Suspense>
        )}

        {/* Loading MCP Suggestions */}
        {loadingMcpSuggestions && (
          <div className="flex items-center justify-center min-h-screen">
            <div className="text-center">
              <div className="animate-spin h-12 w-12 border-4 border-purple-500 border-t-transparent rounded-full mx-auto mb-4" />
              <h2 className="text-2xl font-bold text-white mb-2">
                Analyzing Your Project...
              </h2>
              <p className="text-gray-400">
                Claude reads your five answers and picks MCP servers that could fit
              </p>
            </div>
          </div>
        )}

        {/* Lazy-loaded non-panel pages */}
        <Suspense fallback={<LazyLoadFallback />}>
          {/* Architect Demo - For marketing videos */}
          {currentView === "architect-demo" && <ArchitectDemo />}

          {/* YOLO Mode View */}
          {currentView === "yolo" && (
            <YoloModeWithEngagement
              onToggle={handleYoloModeToggle}
              statistics={
                forge.yoloMode.statistics || {
                  actionsToday: 0,
                  successRate: 0,
                  timesSaved: 0,
                  issuesFixed: 0,
                  performanceGain: 0,
                  costSaved: 0,
                }
              }
              recentActions={forge.yoloMode.history || []}
            />
          )}
        </Suspense>

        {/* Terminal View (Legacy) */}
        {currentView === "terminal" && (
          <Suspense fallback={<LazyLoadFallback />}>
            <TerminalView />
          </Suspense>
        )}
      </main>

      {/* Full-width AppShell views - rendered outside constrained main */}
      <Suspense fallback={<LazyLoadFallback />}>
        {currentView === "dashboard" && <DashboardLive projectName={props.openName} onOpenVision={() => setCurrentView("vision-display")} />}
        {currentView === "vision-display" && <VisionPage />}
        {currentView === "command" && <CommandPage projectName={props.openName} />}
        {currentView === "architect" && <ArchitectPage />}
      </Suspense>

      {/* Infinity Terminal View - full-width with own AppShell */}
      {currentView === "infinity-terminal" && (
        <Suspense fallback={<LazyLoadFallback />}>
          <InfinityTerminalView
            onNavigate={(viewId) => setCurrentView(viewId)}
            projectId={activeRunspace?.id}
            folder={props.openFolder}
          />
        </Suspense>
      )}

      {/* Marketing Landing Page - full-width standalone layout */}
      {currentView === "marketing" && (
        <Suspense fallback={<LazyLoadFallback />}>
          <LandingPage />
        </Suspense>
      )}

      {/* Projects Management Modal */}
      <Suspense fallback={null}>
        <ProjectsManagement
          isOpen={showProjectsManagement}
          onClose={() => props.setShowProjectsManagement(false)}
          runspaces={runspaces}
          activeRunspaceId={activeRunspace?.id || null}
          onRefresh={loadRunspaces}
          onSwitch={handleRunspaceSwitch}
          onStart={handleRunspaceStart}
          onStop={handleRunspaceStop}
          onDelete={handleRunspaceDelete}
          onNew={handleNewProject}
        />
      </Suspense>

      {/* New Project: gone from the page when closed, so it opens empty the next time */}
      {props.showNewProject && (
        <Suspense fallback={null}>
          <NewProjectDialog
            openFolder={props.openFolder}
            openFolderListed={props.openFolderListed}
            onCreate={props.handleProjectCreate}
            onDone={props.handleProjectCreated}
            onClose={() => props.setShowNewProject(false)}
          />
        </Suspense>
      )}

      {/* Error Display */}
      <ErrorDisplay
        // The Vision page has the reason in its own place
        errors={forge.errors.filter((e): e is string => typeof e === "string" && !(currentView === "vision-display" && e === forge.vision.error))}
        connected={serverConnected}
        onRetry={() => {
          if (forge.vision.error) void forge.vision.refresh();
          if (forge.projectState.error) void forge.projectState.refresh();
          if (forge.agentActivities.error) void forge.agentActivities.refresh();
          if (forge.architectureDecisions.error) void forge.architectureDecisions.refresh();
        }}
      />

      {/* Feedback form: opened from the header or the banner (DIRECTIVE-NXTG-20261014-15) */}
      <BetaFeedback open={feedbackModalOpen} showTrigger={false} onClose={() => setFeedbackModalOpen(false)} />
      <Changelog isOpen={showChangelog} onClose={() => setShowChangelog(false)} />


      {/* Real-time Activity Feed (floating) */}
      {(activities || []).length > 0 && currentView === "dashboard" && (
        <div className="fixed bottom-4 left-4 max-w-sm bg-gray-900/90 backdrop-blur-sm border border-gray-700 rounded-lg p-4 max-h-64 overflow-y-auto">
          <h4 className="text-sm font-semibold text-gray-400 mb-2">
            Live Activity
          </h4>
          <div className="space-y-2">
            {(activities || []).slice(0, 5).map((activity: AgentActivity, idx: number) => (
              <div
                key={activity.agentId || idx}
                className="flex items-start space-x-2"
              >
                <div className="h-2 w-2 bg-green-500 rounded-full mt-1 animate-pulse" />
                <div className="flex-1">
                  <p className="text-xs text-white">{activity.agentId}</p>
                  <p className="text-xs text-gray-400">{activity.action}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
