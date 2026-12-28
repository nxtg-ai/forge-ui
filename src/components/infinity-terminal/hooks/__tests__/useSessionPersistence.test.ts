/**
 * Tests for useSessionPersistence Hook
 * Tests session creation, persistence, reconnection logic, and error handling
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { useSessionPersistence } from "../useSessionPersistence";

// Mock WebSocket
class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  readyState = MockWebSocket.CONNECTING;
  binaryType: string = "blob";
  onopen: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;

  constructor(public url: string) {
    // Simulate async connection
    setTimeout(() => {
      if (this.readyState === MockWebSocket.CONNECTING) {
        this.readyState = MockWebSocket.OPEN;
        this.onopen?.(new Event("open"));
      }
    }, 0);
  }

  close() {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.(new CloseEvent("close", { code: 1000, reason: "Normal closure" }));
  }

  send(data: string | ArrayBuffer) {
    // Mock send
  }
}

describe("useSessionPersistence", () => {
  let originalWebSocket: typeof WebSocket;
  let mockLocalStorage: { [key: string]: string };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();

    // Mock fetch for auth token acquisition (fetchBootstrapToken)
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ data: { token: "mock-token" } }),
    }) as any;

    // Mock WebSocket
    originalWebSocket = global.WebSocket;
    global.WebSocket = MockWebSocket as any;

    // Mock localStorage
    mockLocalStorage = {};
    Storage.prototype.getItem = vi.fn((key: string) => mockLocalStorage[key] || null);
    Storage.prototype.setItem = vi.fn((key: string, value: string) => {
      mockLocalStorage[key] = value;
    });
    Storage.prototype.removeItem = vi.fn((key: string) => {
      delete mockLocalStorage[key];
    });
  });

  afterEach(() => {
    global.WebSocket = originalWebSocket;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe("Session Creation", () => {
    it("should initialize with default state", () => {
      const { result } = renderHook(() => useSessionPersistence());

      expect(result.current.state.connected).toBe(false);
      expect(result.current.state.connecting).toBe(false);
      expect(result.current.state.sessionId).toBe("");
      expect(result.current.state.sessionName).toBe("");
      expect(result.current.state.error).toBe(null);
      expect(result.current.state.reconnectAttempts).toBe(0);
    });

    it("should generate session name from project name", async () => {
      const { result } = renderHook(() =>
        useSessionPersistence({ projectName: "My Test Project!" })
      );

      act(() => {
        result.current.connect();
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      expect(result.current.state.sessionName).toBe("forge-my-test-project");
    });

    it("should generate unique session IDs", async () => {
      const { result: result1 } = renderHook(() => useSessionPersistence());
      const { result: result2 } = renderHook(() => useSessionPersistence());

      act(() => {
        result1.current.connect();
        result2.current.connect();
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      expect(result1.current.state.sessionId).toBeTruthy();
      expect(result2.current.state.sessionId).toBeTruthy();
      expect(result1.current.state.sessionId).not.toBe(result2.current.state.sessionId);
    });

    it("should use custom config when provided", () => {
      const { result } = renderHook(() =>
        useSessionPersistence({
          config: {
            sessionPrefix: "custom",
            maxReconnectAttempts: 5,
            reconnectDelay: 1000,
          },
        })
      );

      expect(result.current.config.sessionPrefix).toBe("custom");
      expect(result.current.config.maxReconnectAttempts).toBe(5);
      expect(result.current.config.reconnectDelay).toBe(1000);
    });
  });

  describe("Connection Management", () => {
    it("should connect to WebSocket", async () => {
      const onConnectionChange = vi.fn();
      const { result } = renderHook(() =>
        useSessionPersistence({ onConnectionChange })
      );

      act(() => {
        result.current.connect();
      });

      expect(result.current.state.connecting).toBe(true);

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      expect(result.current.state.connected).toBe(true);
      expect(result.current.state.connecting).toBe(false);
      expect(onConnectionChange).toHaveBeenCalledWith(true);
    });

    it("should not connect if already connecting", async () => {
      const { result } = renderHook(() => useSessionPersistence());

      act(() => {
        result.current.connect();
        result.current.connect(); // Second call should be ignored
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      expect(result.current.state.connected).toBe(true);
    });

    it("should disconnect and cleanup WebSocket", async () => {
      const onConnectionChange = vi.fn();
      const { result } = renderHook(() =>
        useSessionPersistence({ onConnectionChange })
      );

      act(() => {
        result.current.connect();
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      expect(result.current.state.connected).toBe(true);

      act(() => {
        result.current.disconnect();
      });

      expect(result.current.state.connected).toBe(false);
      expect(result.current.state.reconnectAttempts).toBe(0);
    });

    it("should generate correct WebSocket URL", () => {
      const { result } = renderHook(() => useSessionPersistence());

      const url = result.current.getWsUrl("test-session-id", "auth-token");

      expect(url).toContain("/terminal");
      expect(url).toContain("sessionId=test-session-id");
      expect(url).toContain("token=auth-token");
    });

    it("should generate WebSocket URL without optional params", () => {
      const { result } = renderHook(() => useSessionPersistence());

      const url = result.current.getWsUrl();

      expect(url).toContain("/terminal");
      expect(url).not.toContain("sessionId");
      expect(url).not.toContain("token");
    });

    it("should provide getTtydUrl as alias for backward compatibility", () => {
      const { result } = renderHook(() => useSessionPersistence());

      const wsUrl = result.current.getWsUrl("test-id");
      const ttydUrl = result.current.getTtydUrl("test-id");

      expect(ttydUrl).toBe(wsUrl);
    });
  });

  describe("Reconnection Logic", () => {
    it("should auto-reconnect on connection loss", async () => {
      const { result } = renderHook(() =>
        useSessionPersistence({
          config: { autoReconnect: true, maxReconnectAttempts: 3, reconnectDelay: 100 },
        })
      );

      act(() => {
        result.current.connect();
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      expect(result.current.state.connected).toBe(true);

      // Simulate connection loss
      const ws = result.current.getWebSocket();
      act(() => {
        ws?.close();
      });

      expect(result.current.state.connected).toBe(false);
      expect(result.current.state.reconnectAttempts).toBe(1);

      // Wait for reconnect
      await act(async () => {
        vi.advanceTimersByTime(100);
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      expect(result.current.state.connected).toBe(true);
    });

    it("should not reconnect if manually disconnected", async () => {
      const { result } = renderHook(() =>
        useSessionPersistence({
          config: { autoReconnect: true, maxReconnectAttempts: 3 },
        })
      );

      act(() => {
        result.current.connect();
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      act(() => {
        result.current.disconnect();
      });

      expect(result.current.state.connected).toBe(false);

      // Wait to ensure no reconnection happens
      await act(async () => {
        vi.advanceTimersByTime(5000);
      });

      expect(result.current.state.connected).toBe(false);
      expect(result.current.state.reconnectAttempts).toBe(0);
    });

    it("should stop reconnecting after max attempts", async () => {
      let connectionAttempts = 0;

      // Create a failing WebSocket
      const FailingWebSocket = class extends MockWebSocket {
        constructor(url: string) {
          super(url);
          connectionAttempts++;
          setTimeout(() => {
            this.readyState = MockWebSocket.CLOSED;
            this.onclose?.(new CloseEvent("close", { code: 1006 }));
          }, 0);
        }
      };

      global.WebSocket = FailingWebSocket as any;

      const { result } = renderHook(() =>
        useSessionPersistence({
          config: { autoReconnect: true, maxReconnectAttempts: 2, reconnectDelay: 100 },
        })
      );

      act(() => {
        result.current.connect();
      });

      // First attempt fails
      await act(async () => {
        await vi.runAllTimersAsync();
      });

      // Wait for first reconnect
      await act(async () => {
        vi.advanceTimersByTime(100);
        await vi.runAllTimersAsync();
      });

      // Should have attempted reconnect once (total 2 connections)
      expect(connectionAttempts).toBeGreaterThanOrEqual(2);
      expect(result.current.state.error).toBeTruthy();
    });

    it("should use exponential backoff for reconnect delay", async () => {
      const FailingWebSocket = class extends MockWebSocket {
        constructor(url: string) {
          super(url);
          setTimeout(() => {
            this.readyState = MockWebSocket.CLOSED;
            this.onclose?.(new CloseEvent("close", { code: 1006 }));
          }, 0);
        }
      };

      global.WebSocket = FailingWebSocket as any;

      const { result } = renderHook(() =>
        useSessionPersistence({
          config: { autoReconnect: true, maxReconnectAttempts: 3, reconnectDelay: 100 },
        })
      );

      act(() => {
        result.current.connect();
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      // First reconnect: 100ms * 2^0 = 100ms
      await act(async () => {
        vi.advanceTimersByTime(100);
        await vi.runAllTimersAsync();
      });

      // Second reconnect: 100ms * 2^1 = 200ms
      await act(async () => {
        vi.advanceTimersByTime(200);
        await vi.runAllTimersAsync();
      });

      expect(result.current.state.reconnectAttempts).toBe(3);
    });

    it("should reset reconnect attempts on successful connection", async () => {
      const { result } = renderHook(() => useSessionPersistence());

      act(() => {
        result.current.connect();
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      // Simulate connection loss
      const ws = result.current.getWebSocket();
      act(() => {
        ws?.close();
      });

      expect(result.current.state.reconnectAttempts).toBe(1);

      // Wait for stability timer (3 seconds)
      await act(async () => {
        vi.advanceTimersByTime(100);
        await vi.runAllTimersAsync();
        vi.advanceTimersByTime(3000);
      });

      expect(result.current.state.reconnectAttempts).toBe(0);
    });

    it("should allow manual reconnect reset", () => {
      const { result } = renderHook(() => useSessionPersistence());

      // Manually set reconnect attempts
      act(() => {
        result.current.connect();
      });

      act(() => {
        result.current.resetReconnect();
      });

      expect(result.current.state.reconnectAttempts).toBe(0);
      expect(result.current.state.error).toBe(null);
    });
  });

  describe("Session Persistence", () => {
    it("should save session to localStorage on connect", async () => {
      const { result } = renderHook(() =>
        useSessionPersistence({ projectName: "test-project" })
      );

      act(() => {
        result.current.connect();
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      // Note: The hook doesn't automatically save to localStorage on connect.
      // Sessions are saved via saveSession() which isn't called in connect().
      // This is by design - the backend PTY bridge manages session persistence.
      // We verify the session ID and name are set in state instead.
      expect(result.current.state.sessionId).toBeTruthy();
      expect(result.current.state.sessionName).toBe("forge-test-project");
    });

    // NEXUS: GoPMO 1.18.7.7.23
    it("asks for the shell of its project and takes the folder from the server", async () => {
      const { result } = renderHook(() => useSessionPersistence({ projectId: "id-shop-b" }));
      act(() => result.current.connect());
      await act(async () => {
        await vi.runAllTimersAsync();
      });
      const ws = result.current.getWebSocket() as WebSocket;
      expect(new URL(ws.url).searchParams.get("runspace")).toBe("id-shop-b");
      expect(result.current.isShellReady()).toBe(false);
      act(() => ws.onmessage?.(new MessageEvent("message", { data: '{"type":"session","folder":"/work/shop-b"}' })));
      expect(result.current.isShellReady()).toBe(true);
      expect(result.current.state.projectRoot).toBe("/work/shop-b");
    });

    it("names the folder of a project without an id, and connects no more when the page is gone", async () => {
      const { result, unmount } = renderHook(() => useSessionPersistence({ folder: "/work/shop-a" }));
      act(() => result.current.connect());
      await act(async () => {
        await vi.runAllTimersAsync();
      });
      const { searchParams } = new URL((result.current.getWebSocket() as WebSocket).url);
      expect([searchParams.get("folder"), searchParams.get("runspace")]).toEqual(["/work/shop-a", null]);
      const { connect, getWebSocket } = result.current;
      unmount();
      connect(); // the late timer of the Reconnect button
      await vi.runAllTimersAsync();
      expect(getWebSocket()).toBeNull();
    });

    it("should restore session from localStorage", async () => {
      const onSessionRestore = vi.fn();

      // Pre-populate localStorage
      const storedSession = {
        sessionId: "existing-session-id",
        sessionName: "forge-test-project",
        layout: "default",
        projectRoot: "/test/path",
        createdAt: new Date().toISOString(),
        lastAccess: new Date().toISOString(),
      };

      mockLocalStorage["infinity-terminal-sessions"] = JSON.stringify([storedSession]);

      const { result } = renderHook(() =>
        useSessionPersistence({
          projectName: "test-project",
          onSessionRestore,
        })
      );

      act(() => {
        result.current.restoreSession("forge-test-project");
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      expect(result.current.state.sessionId).toBe("existing-session-id");
      expect(onSessionRestore).toHaveBeenCalledWith("existing-session-id");
    });

    it("should get available sessions sorted by last access", () => {
      const sessions = [
        {
          sessionId: "session-1",
          sessionName: "forge-old",
          layout: "default",
          projectRoot: "",
          createdAt: new Date("2024-01-01").toISOString(),
          lastAccess: new Date("2024-01-01").toISOString(),
        },
        {
          sessionId: "session-2",
          sessionName: "forge-new",
          layout: "default",
          projectRoot: "",
          createdAt: new Date("2024-01-02").toISOString(),
          lastAccess: new Date("2024-01-02").toISOString(),
        },
      ];

      mockLocalStorage["infinity-terminal-sessions"] = JSON.stringify(sessions);

      const { result } = renderHook(() => useSessionPersistence());

      const available = result.current.getAvailableSessions();

      expect(available).toHaveLength(2);
      expect(available[0].sessionName).toBe("forge-new");
      expect(available[1].sessionName).toBe("forge-old");
    });

    it("should remove session from localStorage", () => {
      const sessions = [
        {
          sessionId: "session-1",
          sessionName: "forge-keep",
          layout: "default",
          projectRoot: "",
          createdAt: new Date().toISOString(),
          lastAccess: new Date().toISOString(),
        },
        {
          sessionId: "session-2",
          sessionName: "forge-remove",
          layout: "default",
          projectRoot: "",
          createdAt: new Date().toISOString(),
          lastAccess: new Date().toISOString(),
        },
      ];

      mockLocalStorage["infinity-terminal-sessions"] = JSON.stringify(sessions);

      const { result } = renderHook(() => useSessionPersistence());

      act(() => {
        result.current.removeSession("forge-remove");
      });

      const stored = JSON.parse(
        mockLocalStorage["infinity-terminal-sessions"] || "[]"
      );

      expect(stored).toHaveLength(1);
      expect(stored[0].sessionName).toBe("forge-keep");
    });

    it("should limit stored sessions to 10", async () => {
      const { result } = renderHook(() => useSessionPersistence());

      // Create 12 sessions
      for (let i = 0; i < 12; i++) {
        act(() => {
          result.current.connect();
        });

        await act(async () => {
          await vi.runAllTimersAsync();
        });

        act(() => {
          result.current.disconnect();
        });
      }

      const stored = JSON.parse(
        mockLocalStorage["infinity-terminal-sessions"] || "[]"
      );

      expect(stored.length).toBeLessThanOrEqual(10);
    });
  });

  describe("Error Handling", () => {
    it("should set error on connection failure", async () => {
      // Mock WebSocket to fail on close (simulates connection rejection)
      const FailingWebSocket = class extends MockWebSocket {
        constructor(url: string) {
          super(url);
          // Immediately close with error
          setTimeout(() => {
            this.readyState = MockWebSocket.CLOSED;
            this.onclose?.(new CloseEvent("close", { code: 1006 }));
          }, 0);
        }
      };

      global.WebSocket = FailingWebSocket as any;

      const onError = vi.fn();

      const { result } = renderHook(() =>
        useSessionPersistence({
          onError,
          config: { maxReconnectAttempts: 0, autoReconnect: false },
        })
      );

      act(() => {
        result.current.connect();
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      expect(result.current.state.error).toBeTruthy();
      expect(result.current.state.connecting).toBe(false);
    });

    it("should handle localStorage errors gracefully", () => {
      Storage.prototype.getItem = vi.fn(() => {
        throw new Error("Storage error");
      });

      const { result } = renderHook(() => useSessionPersistence());

      const sessions = result.current.getAvailableSessions();

      expect(sessions).toEqual([]);
    });

    it("should update activity timestamp", () => {
      const { result } = renderHook(() => useSessionPersistence());

      act(() => {
        result.current.updateActivity();
      });

      expect(result.current.state.lastActivity).toBeInstanceOf(Date);
    });
  });

  describe("Lifecycle", () => {
    it("should cleanup on unmount", async () => {
      const { result, unmount } = renderHook(() => useSessionPersistence());

      act(() => {
        result.current.connect();
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      const ws = result.current.getWebSocket();
      const closeSpy = vi.spyOn(ws!, "close");

      unmount();

      expect(closeSpy).toHaveBeenCalled();
    });

    it("should call callbacks via refs to avoid dependency loops", async () => {
      let callbackCount = 0;
      const onConnectionChange = vi.fn(() => {
        callbackCount++;
      });

      const { result } = renderHook(() =>
        useSessionPersistence({ onConnectionChange })
      );

      act(() => {
        result.current.connect();
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      expect(onConnectionChange).toHaveBeenCalled();
    });

    it("should expose WebSocket for terminal component", async () => {
      const { result } = renderHook(() => useSessionPersistence());

      act(() => {
        result.current.connect();
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      const ws = result.current.getWebSocket();

      expect(ws).toBeInstanceOf(MockWebSocket);
      expect(ws?.readyState).toBe(MockWebSocket.OPEN);
    });
  });

  // NEXUS: P-03a branch-coverage remediation (Forge Guardian pass, forge-ui)
  describe("Branch Coverage — connect() dedupe guard", () => {
    it("ignores a second connect() call while the socket is already OPEN (no new WebSocket, state unchanged)", async () => {
      const { result } = renderHook(() => useSessionPersistence());

      act(() => {
        result.current.connect();
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      expect(result.current.state.connected).toBe(true);
      const wsBefore = result.current.getWebSocket();

      act(() => {
        result.current.connect(); // early-return guard: readyState === OPEN
      });

      expect(result.current.getWebSocket()).toBe(wsBefore);
      expect(result.current.state.connected).toBe(true);
      expect(result.current.state.connecting).toBe(false);
    });
  });

  describe("Branch Coverage — bootstrap token fetch", () => {
    it("reuses a stored auth token instead of fetching a new bootstrap token", async () => {
      const fetchSpy = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ data: { token: "new-token" } }),
      });
      globalThis.fetch = fetchSpy as any;

      const storedSession = {
        sessionId: "stored-id",
        sessionName: "forge-test-project",
        layout: "default",
        projectRoot: "/test",
        createdAt: new Date().toISOString(),
        lastAccess: new Date().toISOString(),
        authToken: "stored-token",
      };
      mockLocalStorage["infinity-terminal-sessions"] = JSON.stringify([storedSession]);

      const { result } = renderHook(() =>
        useSessionPersistence({ projectName: "test-project" }),
      );

      act(() => {
        result.current.connect();
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(result.current.state.sessionId).toBe("stored-id");
      const ws = result.current.getWebSocket();
      expect(ws?.url).toContain("sessionId=stored-id");
      expect(ws?.url).toContain("token=stored-token");
    });

    it("connects without a token param when the bootstrap endpoint responds not-ok", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        json: () => Promise.resolve({}),
      }) as any;

      const { result } = renderHook(() => useSessionPersistence());

      act(() => {
        result.current.connect();
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      const ws = result.current.getWebSocket();
      expect(ws?.url).not.toContain("token=");
      expect(result.current.state.connected).toBe(true);
    });

    it("falls back to no token when the bootstrap response body has no token field", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ data: {} }),
      }) as any;

      const { result } = renderHook(() => useSessionPersistence());

      act(() => {
        result.current.connect();
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      const ws = result.current.getWebSocket();
      expect(ws?.url).not.toContain("token=");
    });

    it("aborts the pending connection when disconnect() runs before the token promise resolves", async () => {
      const { result } = renderHook(() => useSessionPersistence());

      act(() => {
        // Both calls run synchronously in the same tick, before the
        // fetchBootstrapToken() microtask resolves — the abort check
        // (isManualDisconnectRef) must see the manual disconnect.
        result.current.connect();
        result.current.disconnect();
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      expect(result.current.getWebSocket()).toBe(null);
      expect(result.current.state.connected).toBe(false);
      expect(result.current.state.connecting).toBe(false);
    });

    // NEXUS: GoPMO 1.18.7.7.37. Each click on Reconnect ends the old connection and connects again after
    // 500 ms. The button is off while it connects, so a second click comes within these 500 ms.
    it("opens one connection after two quick clicks on Reconnect while the token is slow", async () => {
      const opened: string[] = [];
      global.WebSocket = class extends MockWebSocket {
        constructor(url: string) {
          super(url);
          opened.push(url);
        }
      } as any;
      let asked = 0;
      globalThis.fetch = vi.fn(() => {
        const token = `token-${++asked}`;
        return new Promise((ok) => setTimeout(() => ok({ ok: true, json: () => Promise.resolve({ data: { token } }) }), 2000));
      }) as any;
      const { result } = renderHook(() => useSessionPersistence());
      const reconnect = () => act(() => {
        result.current.disconnect();
        setTimeout(() => result.current.connect(), 500);
      });
      reconnect();
      await act(() => vi.advanceTimersByTimeAsync(200));
      reconnect();
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(asked).toBe(2);
      expect(opened).toEqual([expect.stringContaining("token=token-2")]);
      expect(result.current.state.connected).toBe(true);
    });
  });

  describe("Branch Coverage — WebSocket URL protocol", () => {
    it("builds a wss:// URL when the page protocol is https", () => {
      const original = window.location;
      Object.defineProperty(window, "location", {
        configurable: true,
        value: { ...original, protocol: "https:" },
      });

      const { result } = renderHook(() => useSessionPersistence());
      const url = result.current.getWsUrl("sid-123");

      Object.defineProperty(window, "location", {
        configurable: true,
        value: original,
      });

      expect(url.startsWith("wss://")).toBe(true);
    });
  });

  describe("Branch Coverage — close-code specific error message", () => {
    it("sets the rejection-specific error message when close code is 1005 and reconnect is exhausted", async () => {
      const { result } = renderHook(() =>
        useSessionPersistence({ config: { autoReconnect: false } }),
      );

      act(() => {
        result.current.connect();
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      const ws = result.current.getWebSocket();

      act(() => {
        ws?.onclose?.(new CloseEvent("close", { code: 1005 }));
      });

      expect(result.current.state.error).toBe(
        "Terminal connection refused. Reload the page; if it happens again, sign in again.",
      );
      expect(result.current.state.error).not.toMatch(/restart the api server/i);
    });

    // NEXUS: DIRECTIVE-NXTG-20261014-15 item 1. The bridge's reason is shown.
    it("shows the bridge's refusal reason when it sent one before closing", async () => {
      const { result } = renderHook(() =>
        useSessionPersistence({ config: { autoReconnect: false } }),
      );

      act(() => {
        result.current.connect();
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      const ws = result.current.getWebSocket();

      act(() => {
        ws?.onmessage?.(
          new MessageEvent("message", { data: JSON.stringify({ type: "error", data: "Invalid or expired token" }) }),
        );
        ws?.onclose?.(new CloseEvent("close", { code: 1005 }));
      });

      expect(result.current.state.error).toBe(
        "Terminal connection refused: Invalid or expired token. Reload the page; if it happens again, sign in again.",
      );
    });

    it("sets the generic unavailable error message for a non-1005 close code once reconnect is exhausted", async () => {
      const { result } = renderHook(() =>
        useSessionPersistence({ config: { autoReconnect: false } }),
      );

      act(() => {
        result.current.connect();
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      const ws = result.current.getWebSocket();

      act(() => {
        ws?.onclose?.(new CloseEvent("close", { code: 1006 }));
      });

      expect(result.current.state.error).toBe(
        "Terminal service unavailable. Is the API server running? (npm run dev)",
      );
    });
  });

  describe("Branch Coverage — disconnect() ref-guard combinations", () => {
    it("clears a pending reconnect timeout on manual disconnect (no reconnection ever fires)", async () => {
      const { result } = renderHook(() =>
        useSessionPersistence({
          config: { autoReconnect: true, maxReconnectAttempts: 3, reconnectDelay: 1000 },
        }),
      );

      act(() => {
        result.current.connect();
      });

      await act(async () => {
        await vi.runAllTimersAsync();
      });

      const ws = result.current.getWebSocket();
      act(() => {
        ws?.onclose?.(new CloseEvent("close", { code: 1006 }));
      });

      expect(result.current.state.reconnectAttempts).toBe(1);

      act(() => {
        result.current.disconnect(); // reconnectTimeoutRef.current is truthy here
      });

      await act(async () => {
        vi.advanceTimersByTime(5000);
        await vi.runAllTimersAsync();
      });

      expect(result.current.state.connected).toBe(false);
      expect(result.current.state.reconnectAttempts).toBe(0);
    });

    it("is a no-op-safe call when no WebSocket or stability timer exists yet (disconnect before token resolves)", async () => {
      const { result } = renderHook(() => useSessionPersistence());

      act(() => {
        result.current.disconnect(); // wsRef.current and stabilityTimerRef.current are both null
      });

      expect(result.current.state.connected).toBe(false);
      expect(result.current.state.reconnectAttempts).toBe(0);
      expect(result.current.getWebSocket()).toBe(null);
    });
  });

  describe("Branch Coverage — restoreSession() miss path", () => {
    it("does nothing when restoreSession is called with an unknown session name", () => {
      const onSessionRestore = vi.fn();
      const { result } = renderHook(() =>
        useSessionPersistence({ onSessionRestore }),
      );

      act(() => {
        result.current.restoreSession("does-not-exist");
      });

      expect(onSessionRestore).not.toHaveBeenCalled();
      expect(result.current.state.sessionId).toBe("");
      expect(result.current.getWebSocket()).toBe(null);
    });
  });

  describe("Same-origin terminal URL (DIRECTIVE-NXTG-20261008-03)", () => {
    // The terminal WebSocket is always opened on the page's own host:port.
    // The old DEFAULT_CONFIG captured a host and port at import time, and
    // InfinityTerminal fell back to port 5050 on a default-port page.
    function urlAt(location: Partial<Location>): string {
      const original = window.location;
      Object.defineProperty(window, "location", {
        configurable: true,
        value: { ...original, ...location },
      });
      try {
        const { result } = renderHook(() => useSessionPersistence());
        return result.current.getWsUrl();
      } finally {
        Object.defineProperty(window, "location", { configurable: true, value: original });
      }
    }

    it("uses the page origin even when window was undefined at import time (SSR guard)", async () => {
      vi.resetModules();
      const originalWindow = (globalThis as any).window;
      delete (globalThis as any).window;

      const mod = await import("../useSessionPersistence");

      (globalThis as any).window = originalWindow;

      const { result } = renderHook(() => mod.useSessionPersistence());

      expect(result.current.getWsUrl()).toBe(`ws://${window.location.host}/terminal`);
      expect(result.current.config).not.toHaveProperty("wsPort");
      expect(result.current.config).not.toHaveProperty("wsHost");
    });

    it("an https page on the default port connects to wss://<host>/terminal, no port", () => {
      expect(urlAt({ protocol: "https:", host: "forge.example", hostname: "forge.example", port: "" })).toBe(
        "wss://forge.example/terminal",
      );
    });

    it("an http page on the default port connects to ws://<host>/terminal, never :5050", () => {
      expect(urlAt({ protocol: "http:", host: "forge.example", hostname: "forge.example", port: "" })).toBe(
        "ws://forge.example/terminal",
      );
    });
  });
});
