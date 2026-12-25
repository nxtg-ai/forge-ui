import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { logger } from "../../utils/browser-logger";
import { motion } from "framer-motion";
import { SafeAnimatePresence as AnimatePresence } from "../ui/SafeAnimatePresence";
import { MessageSquare, X, Star, Upload, CheckCircle, AlertCircle, ExternalLink, Copy } from "lucide-react";
import {
  FEEDBACK_KINDS,
  SECURITY_POLICY,
  deleteKeptText,
  discussionLink,
  feedbackText,
  keptTexts,
  type FeedbackKind,
  type KeptText,
} from "./feedback-text";

interface BetaFeedbackProps {
  onClose?: () => void;
  /** Controlled open state. When set, the parent opens the form (e.g. from the header). */
  open?: boolean;
  /** Show the floating trigger button. The app header carries the trigger instead (DIRECTIVE-NXTG-20261014-15). */
  showTrigger?: boolean;
}

const QUIET_BUTTON = "px-4 py-2 rounded-lg text-gray-300 hover:text-white bg-gray-800 hover:bg-gray-700 transition-colors";
const MAIN_BUTTON =
  "flex items-center justify-center gap-2 px-6 py-2 bg-gradient-to-r from-purple-600 to-blue-600 text-white rounded-lg hover:shadow-glow-brand disabled:opacity-50 disabled:cursor-not-allowed transition-all";

/** The clipboard takes pictures as PNG only. */
async function asPng(picture: File): Promise<Blob> {
  if (picture.type === "image/png") return picture;
  const bitmap = await createImageBitmap(picture);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The picture could not be converted"))), "image/png"),
  );
}

/** One text that an earlier version kept in the browser while it said that it was submitted. */
const KeptTextRow: React.FC<{ kept: KeptText; onUse: () => void; onDelete: () => void }> = ({ kept, onUse, onDelete }) => {
  const [asking, setAsking] = useState(false);
  return (
    <li className="p-3 bg-gray-950 border border-gray-800 rounded-lg" data-testid="kept-feedback">
      <p className="text-xs text-gray-400">{kept.day ? `${kept.kind}, ${kept.day}` : kept.kind}</p>
      <p className="text-sm text-gray-200 whitespace-pre-wrap break-words max-h-32 overflow-y-auto my-2">{kept.description}</p>
      <div className="flex flex-wrap gap-4 text-sm">
        <button type="button" onClick={onUse} className="text-blue-400 hover:text-blue-300">
          Put it into the form
        </button>
        {asking ? (
          <>
            <button type="button" onClick={onDelete} className="text-red-400 hover:text-red-300">
              Yes, delete it for good
            </button>
            <button type="button" onClick={() => setAsking(false)} className="text-gray-300 hover:text-white">
              Keep it
            </button>
          </>
        ) : (
          <button type="button" onClick={() => setAsking(true)} className="text-gray-400 hover:text-gray-200">
            Delete
          </button>
        )}
      </div>
    </li>
  );
};

/**
 * Feedback form. It sends nothing: the person reads the whole text and takes it to GitHub Discussions,
 * where only they can post it. So it never says that anything was submitted.
 * @param props - {@link BetaFeedbackProps}
 */
export const BetaFeedback: React.FC<BetaFeedbackProps> = ({ onClose, open, showTrigger = true }) => {
  const [isOpen, setIsOpen] = useState(open ?? false);
  const [rating, setRating] = useState(0);
  const [hoveredRating, setHoveredRating] = useState(0);
  const [category, setCategory] = useState<FeedbackKind>("Feature Request");
  const [description, setDescription] = useState("");
  const [screenshot, setScreenshot] = useState<File | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
  /** The person reads the text as it will stand on GitHub. */
  const [reading, setReading] = useState(false);
  /** The person followed the link. Whether they posted anything there cannot be known here. */
  const [followed, setFollowed] = useState(false);
  const [copied, setCopied] = useState<"text" | "picture" | null>(null);
  const [pictureUrl, setPictureUrl] = useState<string | null>(null);
  const [kept, setKept] = useState<KeptText[]>([]);

  const dialog = useRef<HTMLDivElement>(null);

  const text = useMemo(() => feedbackText(category, rating, description), [category, rating, description]);
  const link = useMemo(() => discussionLink(text), [text]);

  useEffect(() => {
    if (!screenshot || !reading || typeof URL.createObjectURL !== "function") return;
    const url = URL.createObjectURL(screenshot);
    setPictureUrl(url);
    return () => {
      setPictureUrl(null);
      URL.revokeObjectURL(url);
    };
  }, [screenshot, reading]);

  // Follow the parent when it controls the open state.
  useEffect(() => {
    if (open !== undefined) setIsOpen(open);
  }, [open]);

  useEffect(() => {
    if (isOpen) setKept(keptTexts());
  }, [isOpen]);

  const handleClose = useCallback(() => {
    setIsOpen(false);
    setRating(0);
    setCategory("Feature Request");
    setDescription("");
    setScreenshot(null);
    setErrorMessage("");
    setReading(false);
    setFollowed(false);
    setCopied(null);
    onClose?.();
  }, [onClose]);

  /** A click beside the form or the Escape key does not throw away what somebody has written. */
  const closeIfEmpty = useCallback(() => {
    if (description.trim() === "" && !screenshot) handleClose();
  }, [description, screenshot, handleClose]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && closeIfEmpty();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isOpen, closeIfEmpty]);

  const handleFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setErrorMessage("Screenshot must be less than 5MB");
      return;
    }
    setScreenshot(file);
    setErrorMessage("");
  }, []);

  const putIntoForm = (old: KeptText) => {
    if (description.trim() === "") setCategory(old.kind);
    setDescription(description.trim() === "" ? old.description : `${description.trimEnd()}\n\n${old.description}`);
    if (rating === 0) setRating(old.rating);
  };

  const removeKept = (old: KeptText) => {
    deleteKeptText(old.id);
    setKept(keptTexts());
  };

  const copy = async (what: "text" | "picture") => {
    setErrorMessage("");
    try {
      if (what === "text") await navigator.clipboard.writeText(text.body);
      else if (screenshot) await navigator.clipboard.write([new ClipboardItem({ "image/png": asPng(screenshot) })]);
      setCopied(what);
    } catch (error) {
      logger.warn("Could not copy:", error);
      setCopied(null);
      setErrorMessage(
        what === "text"
          ? "This browser did not let us copy. Mark the text above and copy it yourself."
          : "This browser did not let us copy the picture. Drag the file into the text field on GitHub.",
      );
    }
  };

  const show = (next: boolean) => {
    // The button that was pressed goes away, so the focus goes to the form, and the form to its top.
    dialog.current?.focus();
    if (dialog.current) dialog.current.scrollTop = 0;
    setReading(next);
    setFollowed(false);
    setCopied(null);
    setErrorMessage("");
  };

  return (
    <>
      {/* Floating Feedback Button */}
      {showTrigger && (
      <motion.button
        onClick={() => setIsOpen(true)}
        aria-label="Send feedback"
        className="fixed bottom-6 right-6 z-40 flex items-center gap-2 px-4 py-3 bg-gradient-to-r from-purple-600 to-blue-600 text-white rounded-full shadow-glow-brand hover:shadow-glow-brand hover:scale-105 transition-all duration-200"
        whileHover={{ scale: 1.05 }}
        whileTap={{ scale: 0.95 }}
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 1 }}
      >
        <MessageSquare className="w-5 h-5" />
        <span className="font-medium">Feedback</span>
      </motion.button>
      )}

      {/* Feedback Modal */}
      <AnimatePresence>
        {isOpen && (
          <>
            {/* Backdrop */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50"
            />

            {/* Modal */}
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              transition={{ type: "spring", stiffness: 300, damping: 30 }}
              className="fixed inset-0 z-50 flex items-center justify-center p-4"
              data-testid="feedback-around"
              onClick={(e) => e.target === e.currentTarget && closeIfEmpty()}
            >
              <div
                ref={dialog}
                tabIndex={-1}
                role="dialog"
                aria-modal="true"
                aria-labelledby="feedback-title"
                className="bg-gray-900 border border-gray-700 rounded-xl shadow-elevation-5 max-w-2xl w-full max-h-[90vh] overflow-y-auto outline-none"
              >
                {/* Header */}
                <div className="flex items-start justify-between gap-3 p-6 border-b border-gray-800">
                  <div>
                    <h2 id="feedback-title" className="text-2xl font-bold text-white">
                      Public preview feedback
                    </h2>
                    <p className="text-sm text-gray-400 mt-1">Help us improve NXTG-Forge by sharing your thoughts</p>
                  </div>
                  <button onClick={handleClose} aria-label="Close" className="p-2 rounded-lg hover:bg-gray-800 transition-colors">
                    <X className="w-5 h-5 text-gray-400" />
                  </button>
                </div>

                {/* Content */}
                <div className="p-6 space-y-6">
                  <p className="text-sm text-gray-300" data-testid="feedback-where">
                    You post your feedback yourself, in GitHub Discussions. Everybody can read it there, and you need a GitHub account.
                    Nothing leaves this browser before you follow the link in the next step. A security problem does not belong
                    there:{" "}
                    <a href={SECURITY_POLICY} target="_blank" rel="noopener noreferrer" className="text-blue-400 hover:text-blue-300 underline">
                      report it privately
                    </a>
                    .
                  </p>

                  {reading ? (
                    <div className="space-y-4" data-testid="feedback-reading">
                      <p className="text-sm text-gray-300">
                        This is the whole text. Copy it, open GitHub, and paste it there if the field is empty. The category is{" "}
                        {text.category === "ideas" ? "Ideas" : "General"}, and you can still change everything.
                      </p>
                      <div className="bg-gray-950 border border-gray-800 rounded-lg p-4 max-h-72 overflow-y-auto">
                        <p className="font-semibold text-white break-words" data-testid="feedback-text-title">
                          {text.title}
                        </p>
                        <p className="mt-3 text-sm text-gray-200 whitespace-pre-wrap break-words" data-testid="feedback-text-body">
                          {text.body}
                        </p>
                      </div>
                      {screenshot && (
                        <div className="flex flex-wrap items-center gap-3 text-sm text-gray-300" data-testid="feedback-picture">
                          {pictureUrl && <img src={pictureUrl} alt="Your screenshot" className="max-h-24 rounded border border-gray-700" />}
                          <p className="flex-1 min-w-48">
                            A link cannot carry a picture. Copy it and paste it into the text on GitHub, or drag the file{" "}
                            <span className="break-all">{screenshot.name}</span> there.
                          </p>
                          <button type="button" onClick={() => copy("picture")} className={QUIET_BUTTON}>
                            {copied === "picture" ? "Picture copied" : "Copy picture"}
                          </button>
                        </div>
                      )}
                      {!link.whole && (
                        <p className="text-sm text-yellow-300" data-testid="feedback-too-long">
                          This text is too long for the link, so the field on GitHub will be empty. Copy it first.
                        </p>
                      )}
                      {followed && (
                        <p role="status" className="text-sm text-gray-200" data-testid="feedback-followed">
                          GitHub opens in a new tab. Everybody can read your feedback once you press "Start discussion" there; we cannot
                          see from here whether you did. The text stays here until you close this form.
                        </p>
                      )}
                    </div>
                  ) : (
                    <>
                      {kept.length > 0 && (
                        <section aria-labelledby="kept-feedback-title" data-testid="kept-feedback-list">
                          <h3 id="kept-feedback-title" className="text-sm font-medium text-yellow-300">
                            {kept.length === 1 ? "One text of yours never reached us" : `${kept.length} texts of yours never reached us`}
                          </h3>
                          <p className="text-sm text-gray-300 mt-1 mb-3">
                            This form told you that we had it. That was wrong: it stayed in this browser. You can post it now, or delete it.
                          </p>
                          <ul className="space-y-3">
                            {kept.map((old, at) => (
                              <KeptTextRow key={`${at} ${old.id}`} kept={old} onUse={() => putIntoForm(old)} onDelete={() => removeKept(old)} />
                            ))}
                          </ul>
                        </section>
                      )}

                      {/* Rating */}
                      <div role="group" aria-labelledby="feedback-rating">
                        <p id="feedback-rating" className="block text-sm font-medium text-gray-300 mb-3">
                          How would you rate your experience?
                        </p>
                        <div className="flex gap-2">
                          {[1, 2, 3, 4, 5].map((star) => (
                            <button
                              key={star}
                              type="button"
                              aria-label={`${star} of 5`}
                              aria-pressed={star === rating}
                              onClick={() => setRating(star)}
                              onMouseEnter={() => setHoveredRating(star)}
                              onMouseLeave={() => setHoveredRating(0)}
                              className="transition-transform hover:scale-110"
                            >
                              <Star
                                className={`w-8 h-8 ${
                                  star <= (hoveredRating || rating) ? "fill-yellow-500 text-yellow-500" : "text-gray-600"
                                }`}
                              />
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Category */}
                      <div>
                        <label htmlFor="feedback-category" className="block text-sm font-medium text-gray-300 mb-2">
                          Category
                        </label>
                        <select
                          id="feedback-category"
                          value={category}
                          onChange={(e) => setCategory(FEEDBACK_KINDS.find((kind) => kind === e.target.value) ?? "Other")}
                          className="w-full px-4 py-2 bg-gray-800 border border-gray-700 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-purple-500"
                        >
                          {FEEDBACK_KINDS.map((kind) => (
                            <option key={kind} value={kind}>
                              {kind}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Description */}
                      <div>
                        <label htmlFor="feedback-description" className="block text-sm font-medium text-gray-300 mb-2">
                          Description
                        </label>
                        <textarea
                          id="feedback-description"
                          value={description}
                          onChange={(e) => setDescription(e.target.value)}
                          placeholder="Tell us what you think..."
                          rows={6}
                          className="w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-purple-500 resize-none"
                        />
                        <p className="text-xs text-gray-500 mt-2">{description.length} characters</p>
                      </div>

                      {/* Screenshot */}
                      <div>
                        <p className="block text-sm font-medium text-gray-300 mb-2">Screenshot (optional)</p>
                        <input type="file" id="screenshot-upload" accept="image/*" onChange={handleFileChange} className="sr-only peer" />
                        <label
                          htmlFor="screenshot-upload"
                          className="flex items-center justify-center gap-2 w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-lg text-gray-400 hover:border-gray-600 peer-focus-visible:ring-2 peer-focus-visible:ring-purple-500 cursor-pointer transition-colors"
                        >
                          <Upload className="w-5 h-5 flex-shrink-0" />
                          <span className="break-all">{screenshot ? screenshot.name : "Choose a picture"}</span>
                        </label>
                        {screenshot && (
                          <div className="mt-2 flex items-center gap-2">
                            <CheckCircle className="w-4 h-4 text-green-500" />
                            <span className="text-sm text-gray-400">{(screenshot.size / 1024).toFixed(0)} KB</span>
                            <button onClick={() => setScreenshot(null)} className="ml-auto text-xs text-red-400 hover:text-red-300">
                              Remove
                            </button>
                          </div>
                        )}
                      </div>
                    </>
                  )}

                  {errorMessage && (
                    <div role="alert" className="flex items-center gap-2 p-3 bg-red-900/20 border border-red-500/30 rounded-lg">
                      <AlertCircle className="w-5 h-5 text-red-400 flex-shrink-0" />
                      <p className="text-sm text-red-300">{errorMessage}</p>
                    </div>
                  )}
                </div>

                {/* Footer */}
                <div className="flex flex-wrap items-center justify-end gap-3 p-6 border-t border-gray-800">
                  {reading ? (
                    <>
                      {followed && (
                        <button type="button" onClick={handleClose} className={QUIET_BUTTON}>
                          Close
                        </button>
                      )}
                      <button type="button" onClick={() => show(false)} className={QUIET_BUTTON}>
                        Back
                      </button>
                      <button type="button" onClick={() => copy("text")} className={MAIN_BUTTON}>
                        <Copy className="w-4 h-4" />
                        {copied === "text" ? "Text copied" : "Copy text"}
                      </button>
                      <a
                        href={link.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setFollowed(true)}
                        className={`flex items-center gap-2 ${QUIET_BUTTON}`}
                        data-testid="feedback-link"
                      >
                        <ExternalLink className="w-4 h-4" />
                        <span>Open GitHub</span>
                      </a>
                    </>
                  ) : (
                    <>
                      <button type="button" onClick={handleClose} className={QUIET_BUTTON}>
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => show(true)}
                        disabled={rating === 0 || description.trim().length === 0}
                        className={MAIN_BUTTON}
                      >
                        Read it before you post it
                      </button>
                    </>
                  )}
                </div>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </>
  );
};
