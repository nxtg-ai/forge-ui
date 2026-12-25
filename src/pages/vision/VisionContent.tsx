/**
 * Vision Content Component
 * Main content area displaying mission, goals, metrics, and constraints
 */

import React from "react";
import { motion } from "framer-motion";
import {
  Mountain,
  Clock,
  TrendingUp,
  Zap,
  Target,
  Trophy,
  AlertTriangle,
  Edit3,
} from "lucide-react";
import { EditableMission } from "./EditableMission";
import { GoalsGrid } from "./GoalsGrid";
import { MetricsGrid } from "./MetricsGrid";
import { formatTimeAgo } from "./utils";
import type { VisionData } from "../../components/types";

interface VisionContentProps {
  vision: VisionData;
  isEditing: boolean;
  onMissionSave: (mission: string, forFolder?: string) => void;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  /** The average of the goals that have a progress, or null when none has. */
  progress: number | null;
}

export const VisionContent: React.FC<VisionContentProps> = ({
  vision,
  isEditing,
  onMissionSave,
  onStartEdit,
  onCancelEdit,
  progress,
}) => {
  return (
    <div className="max-w-4xl mx-auto px-6 py-8 space-y-8">
      {/* Mission Statement Card */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="p-6 rounded-2xl bg-gradient-to-br from-purple-900/20 via-blue-900/10 to-cyan-900/10 border border-purple-500/20"
        data-testid="vision-mission-card"
      >
        <div className="flex items-start justify-between mb-4">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-purple-500 to-blue-500 flex items-center justify-center">
              <Mountain className="w-6 h-6 text-white" />
            </div>
            <div>
              <h2 className="text-xl font-bold bg-gradient-to-r from-purple-400 to-blue-400 bg-clip-text text-transparent">
                North Star Vision
              </h2>
              <div className="text-xs text-gray-500">
                {vision.version ? `v${vision.version}` : "No version"} -{" "}
                {vision.lastUpdated ? `Updated ${formatTimeAgo(vision.lastUpdated)}` : "no date in the file"}
              </div>
            </div>
          </div>
          {!isEditing && (
            <button
              onClick={onStartEdit}
              className="px-3 py-1 rounded-lg bg-gray-800 hover:bg-gray-700
                         text-gray-300 text-xs flex items-center gap-1 transition-all"
              data-testid="vision-edit-btn"
            >
              <Edit3 className="w-3 h-3" />
              Edit Vision
            </button>
          )}
        </div>

        {vision.isSample && (
          <div className="mb-4 p-3 rounded-lg bg-amber-900/10 border border-amber-500/20 text-sm text-amber-300" data-testid="vision-sample-notice">
            <p>
              This is old sample text about forge-ui, not about your project. An earlier version wrote it
              to .claude/VISION.md. Save your own mission to replace all of it, or delete the file.
            </p>
            {!isEditing && (
              <button onClick={onStartEdit} className="mt-2 underline" data-testid="vision-sample-replace">
                Replace it with your vision
              </button>
            )}
          </div>
        )}

        <EditableMission
          mission={isEditing && vision.isSample ? "" : vision.mission || ""}
          isEditing={isEditing}
          onSave={onMissionSave}
          onCancel={onCancelEdit}
          onStartEdit={onStartEdit}
          isLocked={false}
        />

        {/* Progress Summary */}
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm mt-6 pt-4 border-t border-gray-800/50">
          <div className="flex items-center gap-1">
            <Clock className="w-4 h-4 text-gray-500" />
            <span className="text-gray-400">Timeframe:</span>
            <span className="text-gray-200 font-medium">{vision.timeframe || "Not set"}</span>
          </div>
          <div className="flex items-center gap-1">
            <TrendingUp className="w-4 h-4 text-gray-500" />
            <span className="text-gray-400">Progress:</span>
            <span className="text-gray-200 font-medium">{progress === null ? "not measured" : `${progress}%`}</span>
          </div>
          <div className="flex items-center gap-1">
            <Zap className="w-4 h-4 text-gray-500" />
            <span className="text-gray-400">Velocity:</span>
            <span className="text-gray-200 font-medium">not measured</span>
          </div>
        </div>
      </motion.div>

      {/* Goals Section */}
      {vision.goals && Array.isArray(vision.goals) && vision.goals.length > 0 && (
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1 }}
          data-testid="vision-goals-section"
        >
          <h3 className="text-lg font-semibold mb-4 flex items-center gap-2">
            <Target className="w-5 h-5 text-blue-400" />
            Strategic Goals
          </h3>
          <GoalsGrid goals={vision.goals} isLocked={false} />
        </motion.div>
      )}

      {/* Metrics Section */}
      {vision.successMetrics && Array.isArray(vision.successMetrics) && vision.successMetrics.length > 0 && (
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.2 }}
          data-testid="vision-metrics-section"
        >
          <h3 className="text-lg font-semibold mb-4 flex items-center gap-2">
            <Trophy className="w-5 h-5 text-yellow-400" />
            Success Metrics
          </h3>
          <MetricsGrid metrics={vision.successMetrics} />
        </motion.div>
      )}

      {/* Constraints Section */}
      {vision.constraints && vision.constraints.length > 0 && (
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.3 }}
          data-testid="vision-constraints-section"
        >
          <h3 className="text-lg font-semibold mb-4 flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-amber-400" />
            Constraints & Boundaries
          </h3>
          <div className="p-4 rounded-xl bg-amber-900/10 border border-amber-500/20">
            <ul className="space-y-2">
              {vision.constraints.map((constraint, idx) => (
                <li key={idx} className="flex items-start gap-2 text-sm">
                  <span className="text-amber-400 mt-0.5">-</span>
                  <span className="text-gray-300">{constraint}</span>
                </li>
              ))}
            </ul>
          </div>
        </motion.div>
      )}
    </div>
  );
};
