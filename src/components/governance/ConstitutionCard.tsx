import React, { useState } from "react";
import { motion } from "framer-motion";
import { Shield, Target, Activity } from "lucide-react";
import { isSampleConstitution, writtenConfidence } from "../../core/sample-texts";
import type { Constitution } from "../../types/governance.types";
import { useDraft } from "../../hooks/useDraft";
import { apiFetch } from "../../utils/api-fetch";

interface ConstitutionCardProps {
  constitution: Constitution;
}

/** Asks for the project's directive and saves it. The card then gets the new state from the server. */
const WriteDirective: React.FC = () => {
  const { text, setText, writtenFor, forget } = useDraft("directive");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const response = await apiFetch("/api/governance/directive", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ directive: text, forFolder: writtenFor.current }),
      });
      if (response.ok) forget();
      else setError(((await response.json()) as { error?: string }).error ?? "Not saved");
    } catch {
      setError("Not saved: the server did not answer");
    }
    setSaving(false);
  };

  return (
    <form onSubmit={save} className="mt-2 flex gap-2">
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={2000}
        aria-label="Your directive"
        placeholder="What is this project for?"
        className="flex-1 min-w-0 px-2 py-1 bg-gray-900 border border-gray-700 rounded text-xs text-gray-200"
        data-testid="constitution-directive-input"
      />
      <button
        type="submit"
        disabled={saving || !text.trim()}
        className="px-2 py-1 rounded text-xs bg-purple-500/20 text-purple-300 border border-purple-500/30 disabled:opacity-50"
        data-testid="constitution-directive-save"
      >
        Save
      </button>
      {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
    </form>
  );
};

/** Governance panel card displaying the active constitution directive, strategic vision points, and confidence score.
 * @param props - {@link ConstitutionCardProps}
 */
export const ConstitutionCard: React.FC<ConstitutionCardProps> = ({
  constitution,
}) => {
  const isSample = isSampleConstitution(constitution);
  const confidence = writtenConfidence(constitution);
  // The file is written by hand too: one text instead of a list is one line.
  const vision = [constitution.vision ?? []].flat().filter((line) => typeof line === "string");

  const getStatusColor = (status: string) => {
    switch (status) {
      case "PLANNING":
        return "bg-violet-500/20 text-violet-400 border-violet-500/30";
      case "EXECUTION":
        return "bg-blue-500/20 text-blue-400 border-blue-500/30";
      case "REVIEW":
        return "bg-green-500/20 text-green-400 border-green-500/30";
      case "BLOCKED":
        return "bg-red-500/20 text-red-400 border-red-500/30";
      default:
        return "bg-gray-500/20 text-gray-400 border-gray-500/30";
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      className="bg-gradient-to-br from-gray-800 to-gray-950 rounded-lg border border-purple-500/30 p-4"
      data-testid="governance-constitution-card"
    >
      {/* Header */}
      <div className="flex items-start justify-between mb-3">
        <div className="flex items-center gap-2">
          <Shield className="w-5 h-5 text-purple-400" />
          <h3 className="font-semibold text-sm">Constitution</h3>
        </div>
        {constitution.status && (
          <div
            className={`px-2 py-0.5 rounded text-xs border ${getStatusColor(constitution.status)}`}
          >
            {constitution.status}
          </div>
        )}
      </div>

      {/* Directive */}
      <div className="mb-4 p-3 bg-gray-950/50 rounded-md border-l-2 border-purple-500">
        <p className="text-xs text-gray-400 mb-1">Current Directive</p>
        <p className="text-sm font-medium text-gray-200">
          {constitution.directive || "No directive yet"}
        </p>
        {isSample && (
          <p className="mt-2 text-xs text-amber-400" data-testid="constitution-sample-notice">
            This card shows old sample text about forge-ui, not about your project. An earlier version
            wrote it to .claude/governance.json. Save your own directive to replace all of it.
          </p>
        )}
        {(isSample || !constitution.directive) && <WriteDirective />}
      </div>

      {/* Vision Points */}
      {vision.length > 0 && <div className="space-y-2 mb-4">
        <p className="text-xs text-gray-500 mb-2">Strategic Vision</p>
        {vision.map((item, idx) => (
          <motion.div
            key={idx}
            initial={{ x: -20, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            transition={{ delay: idx * 0.1 }}
            className="flex items-start gap-2"
            data-testid={`constitution-vision-item-${idx}`}
          >
            <Target className="w-3 h-3 text-blue-400 mt-0.5 flex-shrink-0" />
            <span className="text-xs text-gray-300">{item}</span>
          </motion.div>
        ))}
      </div>}

      {/* Confidence: only what a person wrote. The sample's and our setup's 100 % were never measured. */}
      {confidence === null ? (
        <p className="text-xs text-gray-500">Confidence: not measured</p>
      ) : <div>
        <div className="flex justify-between gap-2 text-xs mb-1">
          <span className="text-gray-500">Confidence, as written in governance.json</span>
          <span className="text-purple-400">{confidence}%</span>
        </div>
        <div className="h-1 bg-gray-800 rounded-full overflow-hidden">
          <motion.div
            className="h-full bg-gradient-to-r from-purple-500 to-blue-500"
            initial={{ width: 0 }}
            animate={{ width: `${confidence}%` }}
            transition={{ duration: 1, ease: [0.16, 1, 0.3, 1] }}
          />
        </div>
      </div>}
    </motion.div>
  );
};
