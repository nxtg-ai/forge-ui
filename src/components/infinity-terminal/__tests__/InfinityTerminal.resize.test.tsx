/**
 * InfinityTerminal Resize Tests
 * Verifies terminal properly recalculates width when panels are toggled
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, act } from "@testing-library/react";
import { InfinityTerminal } from "../InfinityTerminal";
import { useSessionPersistence } from "../hooks/useSessionPersistence";

// Storage for mock instances - populated in beforeEach
const mocks = {
  fitAddon: null as any,
  terminal: null as any,
  resizeObserver: null as any,
  resizeObserverCallback: null as any,
};

// Mock xterm.js with proper constructor functions
vi.mock("@xterm/xterm", () => ({
  // Must use function() not arrow function to work as constructor
  Terminal: function Terminal() {
    return mocks.terminal;
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: function FitAddon() {
    return mocks.fitAddon;
  },
}));

vi.mock("@xterm/addon-web-links", () => ({
  WebLinksAddon: function WebLinksAddon() {
    return {};
  },
}));

// Mock session persistence hook
vi.mock("../hooks/useSessionPersistence", () => ({
  useSessionPersistence: vi.fn(() => ({
    state: {
      sessionId: "test-session",
      sessionName: "test-session",
      connected: true,
      connecting: false,
      reconnectAttempts: 0,
      error: null,
    },
    connect: vi.fn(),
    disconnect: vi.fn(),
    resetReconnect: vi.fn(),
    restoreSession: vi.fn(),
    getAvailableSessions: vi.fn(() => []),
    getWebSocket: vi.fn(() => ({
      readyState: WebSocket.OPEN,
      send: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
    isShellReady: vi.fn(() => true),
    getTtydUrl: vi.fn(() => "ws://localhost:5050/terminal"),
  })),
}));

describe("InfinityTerminal - Resize on Panel Toggle", () => {
  let originalResizeObserver: typeof ResizeObserver;
  let originalRAF: typeof requestAnimationFrame;

  beforeEach(() => {
    // Reset all mocks
    vi.clearAllMocks();

    // Create mock FitAddon
    mocks.fitAddon = {
      fit: vi.fn(),
    };

    // Create mock Terminal
    mocks.terminal = {
      loadAddon: vi.fn(),
      open: vi.fn(),
      writeln: vi.fn(),
      write: vi.fn(),
      reset: vi.fn(),
      onData: vi.fn(() => ({ dispose: vi.fn() })),
      onResize: vi.fn(() => ({ dispose: vi.fn() })),
      cols: 80,
      rows: 24,
      dispose: vi.fn(),
    };

    // Create mock ResizeObserver instance
    mocks.resizeObserver = {
      observe: vi.fn(),
      disconnect: vi.fn(),
      unobserve: vi.fn(),
    };

    // Save originals
    originalResizeObserver = global.ResizeObserver;
    originalRAF = global.requestAnimationFrame;

    // Mock ResizeObserver using a proper constructor function
    function MockResizeObserver(
      this: any,
      callback: ResizeObserverCallback
    ): ResizeObserver {
      mocks.resizeObserverCallback = callback;
      return mocks.resizeObserver;
    }
    global.ResizeObserver = MockResizeObserver as any;

    // Mock requestAnimationFrame
    global.requestAnimationFrame = function (cb: FrameRequestCallback): number {
      cb(0);
      return 0;
    };
  });

  afterEach(() => {
    // Restore originals
    global.ResizeObserver = originalResizeObserver;
    global.requestAnimationFrame = originalRAF;
    vi.restoreAllMocks();
  });

  // NEXUS: GoPMO 1.18.7.7.23. Old text can hold questions, for example where the cursor is.
  it("does not type the answers to old text into the shell", () => {
    const socket = { readyState: WebSocket.OPEN, send: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const state = vi.mocked(useSessionPersistence)();
    vi.mocked(useSessionPersistence).mockReturnValue({ ...state, getWebSocket: () => socket as unknown as WebSocket });
    render(<InfinityTerminal />);
    const receive = socket.addEventListener.mock.calls.find(([type]) => type === "message")![1];
    const type = mocks.terminal.onData.mock.calls[0][0];
    const typed = () => socket.send.mock.calls.map(([sent]) => JSON.parse(sent)).filter((sent) => sent.type === "input").map((sent) => sent.data);

    receive({ data: JSON.stringify({ type: "output", data: "old\u001b[6n", replay: true }) });
    type("\u001b[1;4R"); // xterm's answer, while it writes
    mocks.terminal.write.mock.calls[0][1](); // the old text is written
    type("ls");
    expect(typed()).toEqual(["ls"]);
    // The old text is the whole text: it takes the place of what was there.
    expect(mocks.terminal.reset.mock.invocationCallOrder[0]).toBeLessThan(mocks.terminal.write.mock.invocationCallOrder[0]);
  });

  // NEXUS: GoPMO 1.18.7.7.46.
  describe("keys typed while it connects", () => {
    const socket = { readyState: WebSocket.OPEN as number, send: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const typed = () => socket.send.mock.calls.map(([sent]) => JSON.parse(sent)).filter((sent) => sent.type === "input").map((sent) => sent.data);
    let ready = false;
    let view: ReturnType<typeof render>;
    /** The page as the connection hook sees it now. */
    const now = (connecting: boolean, connected: boolean) => {
      vi.mocked(useSessionPersistence).mockReturnValue({
        ...session,
        state: { ...session.state, connecting, connected },
        getWebSocket: () => (connected ? (socket as unknown as WebSocket) : null),
        isShellReady: () => ready,
      });
      if (view) view.rerender(<InfinityTerminal />);
      else view = render(<InfinityTerminal />);
    };
    let session: ReturnType<typeof useSessionPersistence>;
    const type = (text: string) => mocks.terminal.onData.mock.calls[0][0](text);
    const sessionMessage = () => {
      ready = true;
      socket.addEventListener.mock.lastCall![1]({ data: JSON.stringify({ type: "session" }) });
    };
    beforeEach(() => {
      session = vi.mocked(useSessionPersistence)();
      ready = false;
      view = undefined as unknown as ReturnType<typeof render>;
    });

    it("go into the shell in their order, once it takes keys, and only once", () => {
      now(true, false);
      type("l");
      type("s");
      now(false, true);
      type(" -a");
      expect(typed()).toEqual([]);
      sessionMessage();
      type("\r");
      expect(typed()).toEqual(["ls -a", "\r"]);
    });

    it("go in also when the shell is ready before the page listens", () => {
      now(true, false);
      type("pwd");
      ready = true;
      now(false, true);
      expect(typed()).toEqual(["pwd"]);
    });

    it("are dropped once a shell has been there: they were meant for what ran in it", () => {
      now(true, false);
      now(false, true);
      sessionMessage();
      type("vim notes\r");
      now(false, false);
      type("lost");
      ready = false;
      now(true, false);
      type("rm -rf build\r");
      now(false, true);
      type("\u001b[<0;1;1M"); // the mouse, as the old program asked for it
      sessionMessage(); // a new shell
      expect(typed()).toEqual(["vim notes\r"]);
      type("ls");
      expect(typed()).toEqual(["vim notes\r", "ls"]);
    });

    it("are gone with a connection that failed, and without one nothing is kept", () => {
      now(true, false);
      type("rm notes");
      now(false, false);
      type("old");
      now(true, false);
      type("ls");
      now(false, true);
      sessionMessage();
      expect(typed()).toEqual(["ls"]);
    });
  });

  // NEXUS: GoPMO 1.18.7.7.37. Each connect asks for a token, and there is a limit for a minute.
  it("connects once after two quick clicks on Reconnect, and not at all when the page has gone", () => {
    vi.useFakeTimers();
    const connect = vi.fn();
    const state = vi.mocked(useSessionPersistence)();
    vi.mocked(useSessionPersistence).mockReturnValue({ ...state, connect });
    let reconnect = () => {};
    const { unmount } = render(<InfinityTerminal onReconnectRef={(run) => (reconnect = run)} />);
    vi.advanceTimersByTime(1000);
    connect.mockClear();
    reconnect();
    vi.advanceTimersByTime(200);
    reconnect();
    vi.advanceTimersByTime(2000);
    expect(connect).toHaveBeenCalledTimes(1);
    reconnect();
    unmount();
    vi.advanceTimersByTime(2000);
    expect(connect).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("should create ResizeObserver on mount", () => {
    render(<InfinityTerminal />);

    expect(mocks.resizeObserver.observe).toHaveBeenCalled();
  });

  it("should call fit() when terminal container resizes", async () => {
    render(<InfinityTerminal />);

    // Wait for initialization
    await waitFor(() => {
      expect(mocks.fitAddon.fit).toHaveBeenCalled();
    });

    const initialFitCalls = mocks.fitAddon.fit.mock.calls.length;

    // Trigger ResizeObserver callback
    act(() => {
      if (mocks.resizeObserverCallback) {
        mocks.resizeObserverCallback(
          [
            {
              target: document.createElement("div"),
              contentRect: { width: 800, height: 600 } as DOMRectReadOnly,
              borderBoxSize: [],
              contentBoxSize: [],
              devicePixelContentBoxSize: [],
            },
          ],
          mocks.resizeObserver
        );
      }
    });

    // Should call fit() again via requestAnimationFrame
    await waitFor(() => {
      expect(mocks.fitAddon.fit).toHaveBeenCalledTimes(initialFitCalls + 1);
    });
  });

  it("should call fit() when window resize event fires", async () => {
    render(<InfinityTerminal />);

    await waitFor(() => {
      expect(mocks.fitAddon.fit).toHaveBeenCalled();
    });

    const initialFitCalls = mocks.fitAddon.fit.mock.calls.length;

    // Trigger window resize
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });

    await waitFor(() => {
      expect(mocks.fitAddon.fit).toHaveBeenCalledTimes(initialFitCalls + 1);
    });
  });

  it("should disconnect ResizeObserver on unmount", () => {
    const { unmount } = render(<InfinityTerminal />);

    expect(mocks.resizeObserver.observe).toHaveBeenCalled();

    unmount();

    expect(mocks.resizeObserver.disconnect).toHaveBeenCalled();
  });

  it("should use requestAnimationFrame for resize handling", async () => {
    const rafSpy = vi.spyOn(global, "requestAnimationFrame");

    render(<InfinityTerminal />);

    await waitFor(() => {
      expect(mocks.fitAddon.fit).toHaveBeenCalled();
    });

    // Trigger ResizeObserver
    act(() => {
      if (mocks.resizeObserverCallback) {
        mocks.resizeObserverCallback(
          [
            {
              target: document.createElement("div"),
              contentRect: { width: 800, height: 600 } as DOMRectReadOnly,
              borderBoxSize: [],
              contentBoxSize: [],
              devicePixelContentBoxSize: [],
            },
          ],
          mocks.resizeObserver
        );
      }
    });

    // Should have called requestAnimationFrame
    expect(rafSpy).toHaveBeenCalled();
  });

  it("should handle multiple rapid resize events gracefully", async () => {
    render(<InfinityTerminal />);

    await waitFor(() => {
      expect(mocks.fitAddon.fit).toHaveBeenCalled();
    });

    const initialFitCalls = mocks.fitAddon.fit.mock.calls.length;

    // Trigger multiple resize events rapidly
    act(() => {
      for (let i = 0; i < 5; i++) {
        if (mocks.resizeObserverCallback) {
          mocks.resizeObserverCallback(
            [
              {
                target: document.createElement("div"),
                contentRect: {
                  width: 800 + i * 10,
                  height: 600,
                } as DOMRectReadOnly,
                borderBoxSize: [],
                contentBoxSize: [],
                devicePixelContentBoxSize: [],
              },
            ],
            mocks.resizeObserver
          );
        }
      }
    });

    // Each should trigger fit() via RAF
    await waitFor(() => {
      expect(mocks.fitAddon.fit.mock.calls.length).toBeGreaterThan(
        initialFitCalls
      );
    });
  });
});
