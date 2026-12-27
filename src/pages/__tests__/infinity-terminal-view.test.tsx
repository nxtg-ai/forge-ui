/**
 * The Terminal ends its connection when another project is opened, and says whose shell it shows. It kept
 * the open connection, so the header said one project and the commands ran in the other.
 *
 * NEXUS: GoPMO 1.18.7.7.23 (forge-pm al:eaa8f2f5e9095ff9).
 */
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import InfinityTerminalView from "../infinity-terminal-view";
import { LayoutProvider } from "../../contexts/LayoutContext";
import { ToastProvider } from "../../components/feedback/ToastSystem";

vi.mock("../../components/governance", () => ({ GovernanceHUD: () => null }));
vi.mock("../../components/terminal", () => ({ ContextWindowHUD: () => null }));
const events = vi.hoisted((): string[] => []);
const went = vi.hoisted((): { on?: string } => ({}));
vi.mock("../../components/infinity-terminal", () => ({
  ConnectionBadge: () => null,
  SessionRestoreModal: () => <div data-testid="restore" />,
  InfinityTerminal: ({ projectId, projectName, onSessionStateChange }: {
    projectId?: string; projectName: string; onSessionStateChange: (state: object) => void;
  }) => {
    useEffect(() => {
      events.push(`open ${projectId} ${projectName}`);
      onSessionStateChange({ connected: true, projectRoot: `/work/${projectName}`, wentOn: went.on });
      return () => {
        events.push(`end ${projectId}`);
      };
    }, []); // once for each terminal, as the connection is
    return null;
  },
}));

const page = (projectId: string | undefined, folder: string) => (
  <ToastProvider>
    <LayoutProvider>
      <InfinityTerminalView projectId={projectId} folder={folder} />
    </LayoutProvider>
  </ToastProvider>
);
const stored = (projectRoot: string) =>
  localStorage.setItem("infinity-terminal-sessions", JSON.stringify([{ sessionId: "1", sessionName: "forge-nxtg-forge-v3", projectRoot }]));

beforeEach(() => {
  events.length = 0;
  went.on = undefined;
});
afterEach(() => localStorage.clear());

describe("the Terminal page", () => {
  it("ends the shell's connection at a switch and opens the one of the other project", () => {
    const { rerender } = render(page("a", "/work/shop-a"));
    expect(screen.getByTestId("terminal-folder")).toHaveTextContent("Shell of shop-a, opened in /work/shop-a");
    rerender(page("b", "/work/shop-b"));
    expect(events).toEqual(["open a shop-a", "end a", "open b shop-b"]);
    expect(screen.getByTestId("terminal-folder")).toHaveTextContent("Shell of shop-b, opened in /work/shop-b");
  });

  it("keeps the connection when only the list of projects changes", () => {
    const { rerender } = render(page(undefined, "/work/shop-a"));
    rerender(page("a", "/work/shop-a"));
    expect(events).toEqual(["open undefined shop-a"]);
  });

  it("says on return that the command went on", () => {
    const line = (on?: string) => {
      went.on = on;
      const { unmount } = render(page("a", "/work/shop-a"));
      const text = screen.getByTestId("terminal-folder").textContent;
      unmount();
      return text;
    };
    expect(line()).not.toContain("went on");
    expect(line("running")).toMatch(/went on while you were away\.$/);
    expect(line("ended")).toMatch(/went on while you were away\. It has ended\.$/);
  });

  it("offers a stored session only in its own project", () => {
    stored("");
    const { unmount } = render(page("b", "/work/shop-b"));
    expect(screen.queryByTestId("restore")).toBeNull();
    unmount();
    stored("/work/shop-b");
    render(page("b", "/work/shop-b"));
    expect(screen.getByTestId("restore")).toBeInTheDocument();
  });
});
