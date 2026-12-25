/**
 * "New Project": the folder and the name of a project, which is then added to the list and opened.
 * NEXUS: GoPMO 1.18.7.7.23.
 */
import React, { useEffect, useState } from "react";
import { FolderOpen, X } from "lucide-react";
import { folderName, type CreatedProject, type NewProject } from "../hooks/useProjects";

interface NewProjectDialogProps {
  /** The folder that is open now. */
  openFolder: string;
  /** Whether that folder is in the list. When it is not, there is no way back to it. */
  openFolderListed: boolean;
  onCreate: (project: NewProject) => Promise<CreatedProject>;
  /** Called once the project is added and open, after the person has read a warning, if any. */
  onDone: (created: CreatedProject) => void;
  onClose: () => void;
}

const FIELD =
  "w-full px-4 py-2 bg-gray-950 border border-gray-700 rounded-lg text-gray-100 placeholder-gray-500 focus:border-purple-500 outline-none";

export const NewProjectDialog: React.FC<NewProjectDialogProps> = ({ openFolder, openFolderListed, onCreate, onDone, onClose }) => {
  const [path, setPath] = useState("");
  /** Null until the person types a name; till then it follows the folder. */
  const [ownName, setOwnName] = useState<string | null>(null);
  const [keep, setKeep] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedProject | null>(null);
  const offerToKeep = openFolder !== "" && !openFolderListed;
  const name = ownName ?? folderName(path);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const result = await onCreate({ name: name.trim(), path: path.trim(), keepOpenFolder: offerToKeep && keep });
      if (result.warning) setCreated(result);
      else onDone(result);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  };

  const close = () => {
    if (created) onDone(created);
    else if (!saving) onClose();
  };
  // On the page, not on the form: the form has no focus any more once its button was off while saving.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && close();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[60] flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-project-title"
        className="bg-gray-900 border border-gray-800 rounded-xl shadow-2xl w-full max-w-xl"
        data-testid="new-project-dialog"
      >
        <div className="px-6 py-4 border-b border-gray-800 flex items-center gap-3">
          <FolderOpen className="w-6 h-6 text-purple-400" />
          <h2 id="new-project-title" className="flex-1 text-xl font-bold text-white">
            New Project
          </h2>
          <button type="button" onClick={close} aria-label="Close" className="p-2 rounded-lg hover:bg-gray-800">
            <X className="w-5 h-5 text-gray-400" />
          </button>
        </div>

        {created ? (
          <div className="p-6 space-y-4" data-testid="new-project-warning">
            <p className="text-gray-200">{created.project.displayName} is added and open.</p>
            <p className="text-yellow-300">{created.warning}</p>
            <button type="button" onClick={close} className="px-4 py-2 bg-purple-500 hover:bg-purple-600 text-white rounded-lg">
              Continue
            </button>
          </div>
        ) : (
          <form onSubmit={submit} className="p-6 space-y-4">
            <div>
              <label htmlFor="new-project-path" className="block text-sm text-gray-300 mb-1">
                Folder of the project
              </label>
              <input
                id="new-project-path"
                className={FIELD}
                value={path}
                onChange={(event) => setPath(event.target.value)}
                placeholder="/home/you/my-shop"
                autoFocus
                required
                spellCheck={false}
                data-testid="new-project-path"
              />
              <p className="text-xs text-gray-500 mt-1">
                The whole path of a folder that exists, on the computer where forge-ui runs. forge-ui puts a .forge folder into it and changes
                none of your files.
              </p>
            </div>
            <div>
              <label htmlFor="new-project-name" className="block text-sm text-gray-300 mb-1">
                Name
              </label>
              <input
                id="new-project-name"
                className={FIELD}
                value={name}
                onChange={(event) => setOwnName(event.target.value)}
                required
                data-testid="new-project-name"
              />
            </div>
            {offerToKeep && (
              <label className="flex items-start gap-3 text-sm text-gray-300" data-testid="new-project-keep">
                <input type="checkbox" className="mt-1" checked={keep} onChange={(event) => setKeep(event.target.checked)} />
                <span>
                  Add the folder that is open now too, so that you can come back to it:{" "}
                  <span className="text-gray-100 break-all">{openFolder}</span>
                </span>
              </label>
            )}
            {error && (
              <p role="alert" className="text-red-400 text-sm" data-testid="new-project-error">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={close} className="px-4 py-2 bg-gray-800 hover:bg-gray-700 text-gray-300 rounded-lg">
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 bg-purple-500 hover:bg-purple-600 text-white rounded-lg disabled:opacity-50"
                data-testid="new-project-submit"
              >
                {saving ? "Adding…" : "Add and open"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
