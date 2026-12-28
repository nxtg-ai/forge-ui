/** NEXUS: GoPMO 1.18.7.7.23. */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const heard = vi.hoisted(() => new Map<string, () => void>());
const line = vi.hoisted(() => ({ tell: (_now: { status: string }) => {} }));
vi.mock("../../services/ws-manager", () => ({
  wsManager: {
    subscribe: (type: string, run: () => void) => (heard.set(type, run), () => void heard.delete(type)),
    getState: () => ({ status: "connected" }),
    onStateChange: (run: (now: { status: string }) => void) => {
      line.tell = run;
      run({ status: "connected" });
      return () => {};
    },
  },
}));
import { folderName, useProjects } from "../useProjects";

type Answer = { status?: number; body: unknown };
let answers: Record<string, Answer>;
let asked: Array<{ call: string; body?: unknown }>;
const ok = (data: unknown): Answer => ({ body: { success: true, data } });
const no = (error: string, status = 400): Answer => ({ status, body: { success: false, error } });
const B = { id: "b", name: "b", displayName: "b", path: "/work/b" };

beforeEach(() => {
  asked = [];
  answers = {
    "GET /api/runspaces": ok({ runspaces: [], activeRunspaceId: null, openFolder: "/work/my-shop" }),
    "POST /api/runspaces": ok(B),
    "POST /api/runspaces/b/switch": ok(B),
    "GET /api/vision": ok(null),
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const call = `${init.method ?? "GET"} ${url}`;
    asked.push({ call, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });
    // Any address that the server does not have answers like the server does: 404.
    const { status = 200, body } = answers[call] ?? no("Not found", 404);
    return new Response(JSON.stringify(body), { status });
  });
});
afterEach(() => vi.unstubAllGlobals());

const start = async () => {
  const { result, unmount } = renderHook(() => useProjects());
  await waitFor(() => expect(result.current.openFolder).toBe("/work/my-shop"));
  asked.length = 0;
  return { result, unmount };
};

describe("useProjects", () => {
  it.each([
    ["start", "POST /api/runspaces/b/start"],
    ["stop", "POST /api/runspaces/b/stop"],
    ["remove", "DELETE /api/runspaces/b"],
    ["switchTo", "POST /api/runspaces/b/switch"],
  ] as const)("%s reaches the server and reads the list again", async (action, call) => {
    answers[call] = ok(B);
    const { result } = await start();
    await act(() => result.current[action]("b"));
    expect(asked.map((one) => one.call)).toEqual([call, "GET /api/runspaces"]);
  });

  // NEXUS: GoPMO 1.18.7.7.35 and .38.
  it("calls the open project by its name in the list, else by its folder, and knows when the folder is gone", async () => {
    const { result } = await start();
    expect(result.current).toMatchObject({ openName: "my-shop", openFolderGone: false });
    answers["GET /api/runspaces"] = ok({ runspaces: [{ ...B, displayName: "Shop B" }], activeRunspaceId: "b", openFolder: B.path, openFolderGone: true });
    act(() => heard.get("runspace.updated")!());
    await waitFor(() => expect(result.current).toMatchObject({ openName: "Shop B", openFolderGone: true }));
  });

  it("asks again by itself while the folder is gone, and stops when it is back", async () => {
    answers["GET /api/runspaces"] = ok({ runspaces: [], activeRunspaceId: null, openFolder: "/work/my-shop", openFolderGone: true });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { result } = await start();
    answers["GET /api/runspaces"] = ok({ runspaces: [], activeRunspaceId: null, openFolder: "/work/my-shop", openFolderGone: false });
    await act(() => vi.advanceTimersByTimeAsync(5_100));
    await waitFor(() => expect(result.current.openFolderGone).toBe(false));
    asked.length = 0;
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(asked).toEqual([]);
    vi.useRealTimers();
  });

  // NEXUS: GoPMO 1.18.7.7.33. The Terminal shows the shell of the project that this hook says is open.
  it("does not go back to an older answer that comes late", async () => {
    const { result } = await start();
    const late: Array<(folder: string) => void> = [];
    vi.stubGlobal("fetch", () => new Promise((resolve) => {
      late.push((openFolder) => resolve(new Response(JSON.stringify({ success: true, data: { runspaces: [], activeRunspaceId: null, openFolder } }))));
    }));
    act(() => heard.get("runspace.activated")!());
    act(() => heard.get("runspace.activated")!());
    await waitFor(() => expect(late).toHaveLength(2));
    await act(async () => late[1]("/work/c"));
    await waitFor(() => expect(result.current.openFolder).toBe("/work/c"));
    await act(async () => late[0]("/work/b"));
    expect(result.current.openFolder).toBe("/work/c");
  });

  it("reads the list again when the connection is back", async () => {
    await start();
    act(() => line.tell({ status: "connected" }));
    expect(asked).toEqual([]);
    act(() => line.tell({ status: "disconnected" }));
    act(() => line.tell({ status: "connected" }));
    await waitFor(() => expect(asked.map((one) => one.call)).toEqual(["GET /api/runspaces"]));
  });

  it("passes on the server's own words when an action fails", async () => {
    answers["POST /api/runspaces/b/stop"] = no("Runspace not found: b", 500);
    const { result } = await start();
    await act(() => expect(result.current.stop("b")).rejects.toThrow("Runspace not found: b"));
  });

  it("shows no open project any more once the server says that there is none", async () => {
    answers["GET /api/runspaces"] = ok({ runspaces: [B], activeRunspaceId: "b", openFolder: "/work/my-shop" });
    const { result } = await start();
    expect(result.current.activeProject).toEqual(B);
    answers["GET /api/runspaces"] = ok({ runspaces: [B], activeRunspaceId: null, openFolder: "/work/my-shop" });
    // Another window stopped it
    act(() => heard.get("runspace.activated")!());
    await waitFor(() => expect(result.current.activeProject).toBeNull());
  });

  it("listens only while it is on the page", async () => {
    const { unmount } = await start();
    expect([...heard.keys()].sort()).toEqual(["runspace.activated", "runspace.created", "runspace.deleted", "runspace.updated"]);
    unmount();
    expect(heard.size).toBe(0);
  });

  it("knows whether there is a way back to the open folder", async () => {
    const { result } = await start();
    expect(result.current.openFolderListed).toBe(false);
    answers["GET /api/runspaces"] = ok({ runspaces: [{ ...B, path: "/work/my-shop" }], activeRunspaceId: null, openFolder: "/work/my-shop" });
    await act(() => result.current.reload());
    expect(result.current.openFolderListed).toBe(true);
  });
});

describe("a new project", () => {
  const create = async (keepOpenFolder: boolean) => {
    const { result } = await start();
    let created: Awaited<ReturnType<typeof result.current.create>>;
    await act(async () => {
      created = await result.current.create({ name: "b", path: "/work/b", keepOpenFolder });
    });
    return created!;
  };

  it("is added, then opened, and only then asked for its vision; nothing is written into a vision", async () => {
    expect(await create(true)).toEqual({ project: B, needsVision: true });
    expect(asked).toEqual([
      { call: "POST /api/runspaces", body: { name: "b", path: "/work/b" } },
      { call: "POST /api/runspaces", body: { name: "my-shop", path: "/work/my-shop" } },
      { call: "POST /api/runspaces/b/switch", body: {} },
      { call: "GET /api/runspaces" },
      { call: "GET /api/vision" },
    ]);
  });

  it("leaves the open folder out of the list when the person does not want it there", async () => {
    await create(false);
    expect(asked.filter((one) => one.call === "POST /api/runspaces")).toHaveLength(1);
  });

  it.each([
    ["its own vision", ok({ mission: "Sell shoes", isSample: false }), false],
    ["our old sample text", ok({ mission: "Ours", isSample: true }), true],
  ])("with %s", async (_what, vision, needsVision) => {
    answers["GET /api/vision"] = vision;
    expect((await create(false)).needsVision).toBe(needsVision);
  });

  it("never offers the steps when the vision that is there cannot be read", async () => {
    answers["GET /api/vision"] = no("VISION.md is too large", 500);
    expect(await create(false)).toMatchObject({ needsVision: false, warning: "Its vision could not be read: VISION.md is too large" });
  });

  it("is refused with the server's sentence, and nothing is opened", async () => {
    answers["POST /api/runspaces"] = no("This is not a folder: /work/b");
    const { result } = await start();
    await act(() => expect(result.current.create({ name: "b", path: "/work/b", keepOpenFolder: true })).rejects.toThrow("This is not a folder: /work/b"));
    expect(asked).toHaveLength(1);
  });

  it("is open although the folder before could not be added, and says so", async () => {
    let first = true;
    const before = answers["POST /api/runspaces"];
    Object.defineProperty(answers, "POST /api/runspaces", {
      get: () => (first ? ((first = false), before) : no("Your home folder cannot be a project.")),
    });
    expect((await create(true)).warning).toBe("/work/my-shop is not in the list: Your home folder cannot be a project.");
    expect(asked.map((one) => one.call)).toContain("POST /api/runspaces/b/switch");
  });
});

it("takes the last part of a path as the name", () => {
  expect(["/work/my-shop", "/work/my-shop/", "C:\\work\\shop", "/", ""].map(folderName)).toEqual(["my-shop", "my-shop", "shop", "", ""]);
});
