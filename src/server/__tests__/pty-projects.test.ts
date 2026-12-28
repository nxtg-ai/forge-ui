// @vitest-environment node
/**
 * Each project has a shell of its own in the Terminal. Real shells in two folders: a command that is
 * typed for one project must never run in the other.
 *
 * NEXUS: GoPMO 1.18.7.7.23 (forge-pm al:eaa8f2f5e9095ff9).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { WebSocket, type WebSocketServer } from "ws";

const SECRET = vi.hoisted(() => {
  process.env.FORGE_TERMINAL_KEEPALIVE_MS = "3000";
  process.env.HOME = "/nonexistent"; // no start file of the person who runs the tests
  process.env.SHELL = "/bin/bash";
  return (process.env.FORGE_UI_SECRET = "p".repeat(64));
});
// As the real one: a token opens one connection, then it is spent.
const tokens = vi.hoisted(() => new Set<string>());
vi.mock("../routes/features", () => ({ consumeWSAuthToken: (token?: string) => tokens.delete(token ?? "") }));
vi.unmock("fs");
vi.unmock("node:fs");
// The real one. node-pty reports the end of a shell from a thread of its own, and aborts the whole test
// run when the worker has closed by then. So each test waits until its shells are gone.
const shells = vi.hoisted(() => new Set<number>());
vi.mock("node-pty", async (real) => {
  const pty = await real<typeof import("node-pty")>();
  return {
    ...pty,
    spawn: (...how: Parameters<typeof pty.spawn>) => {
      const shell = pty.spawn(...how);
      shells.add(shell.pid);
      return shell;
    },
  };
});
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

import { cleanupPTYBridge, createPTYBridge } from "../pty-bridge";
import type { RunspaceManager } from "../../core/runspace-manager";

// Real shells on a busy machine.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

interface Project { id: string; path: string; realPath: string; displayName: string; name: string }
let base: string;
let server: http.Server;
let wss: WebSocketServer;
let projects: Record<string, Project>;
let active: string | null;
let windowOpen: boolean;
let windowGone: number;
const clients: WebSocket[] = [];
let asked = 0;
const until = async (what: string, check: () => boolean) => {
  for (let i = 0; i < 300; i += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`waited for: ${what}`);
};

const alive = (shell: number) => {
  try {
    process.kill(shell, 0);
    return true;
  } catch {
    return false;
  }
};

beforeEach(async () => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "forge-shells-")));
  projects = {};
  active = null;
  windowOpen = true;
  for (const name of ["shop-a", "shop-b"]) {
    fs.mkdirSync(path.join(base, name));
    projects[name] = { id: `id-${name}`, name, displayName: name, path: path.join(base, name), realPath: path.join(base, name) };
  }
  const manager = {
    getRunspace: (id: string) => Object.values(projects).find((p) => p.id === id),
    getActiveRunspace: () => (active ? projects[active] : null),
  };
  server = http.createServer();
  wss = createPTYBridge(server, manager as unknown as RunspaceManager, () => (windowOpen ? Date.now() : windowGone));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const client of clients.splice(0)) client.terminate();
  cleanupPTYBridge();
  // By the process and not by onExit, which did not come twice on a busy machine.
  for (const shell of shells) await until("the end of a shell", () => !alive(shell));
  shells.clear();
  await new Promise((resolve) => setTimeout(resolve, 50)); // node-pty's thread hands its last report over
  await new Promise<void>((resolve) => wss.close(() => resolve()));
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(base, { recursive: true, force: true });
});

/** A Terminal in a browser: opens a session, and runs lines in its shell. */
async function terminal(query: Record<string, string>) {
  const { port } = server.address() as { port: number };
  const token = `t-${Math.random()}`;
  tokens.add(token);
  const ws = new WebSocket(`ws://127.0.0.1:${port}/terminal?${new URLSearchParams({ token, ...query })}`, {
    headers: { authorization: `Bearer ${SECRET}` },
  });
  clients.push(ws);
  let session: { sessionId: string; restored: boolean; hasText?: boolean; folder: string; token: string; wentOn?: string } | undefined;
  let text = "";
  let error = "";
  ws.on("message", (raw) => {
    const message = JSON.parse(raw.toString());
    if (message.type === "session") {
      session = message;
      ws.send(JSON.stringify({ type: "ready" }));
    }
    if (message.type === "output") text += message.data;
    if (message.type === "error") error = message.data;
  });
  await until("a session", () => session !== undefined || error !== "");
  const run = (line: string) => ws.send(JSON.stringify({ type: "input", data: `${line}\r` }));
  return {
    ws, run, error: () => error, session: () => session!, text: () => text,
    /** What the shell itself says, by a file, so that no echo counts as an answer. */
    ask: async (value: string) => {
      const file = path.join(base, `answer-${(asked += 1)}`);
      run(`echo "${value}" > '${file}.new' && mv '${file}.new' '${file}'`);
      await until(`an answer to ${value}`, () => fs.existsSync(file));
      return fs.readFileSync(file, "utf-8").trim();
    },
    leave: async () => {
      ws.close();
      await until("the end of the connection", () => ws.readyState === WebSocket.CLOSED);
    },
  };
}
const A = { runspace: "id-shop-a" };
const B = { runspace: "id-shop-b" };

describe("the Terminal's shell belongs to one project", () => {
  it("a known session id together with another project gets that project's shell", async () => {
    const a = await terminal({ sessionId: "same", ...A });
    expect(await a.ask("$PWD")).toBe(projects["shop-a"].path);
    const b = await terminal({ sessionId: "same", ...B });
    expect(b.session()).toMatchObject({ restored: false, hasText: false, folder: projects["shop-b"].path });
    expect(b.session().sessionId).not.toBe("same");
    expect(await b.ask("$PWD")).toBe(projects["shop-b"].path);
    expect(a.ws.readyState).toBe(WebSocket.OPEN); // and nothing happened to the first one
    expect(await a.ask("$PWD")).toBe(projects["shop-a"].path);
  });

  it("a token of the old session opens no other project's shell", async () => {
    const a = await terminal({ sessionId: "same", ...A });
    const { token } = a.session();
    expect((await terminal({ sessionId: "same", ...B, token })).error()).toMatch(/^Authentication required/);
    expect((await terminal({ sessionId: "same", ...A, token })).session().restored).toBe(true);
  });

  it("follows the folder, not the name of a link", async () => {
    const link = path.join(base, "link");
    fs.symlinkSync(projects["shop-a"].path, link);
    projects.link = { ...projects["shop-a"], id: "id-link", path: link };
    const a = await terminal({ sessionId: "one", ...A });
    await a.ask("$(true)");
    a.run("MARK=a");
    const same = await terminal({ sessionId: "two", runspace: "id-link" });
    expect(await same.ask("$MARK")).toBe("a");
    fs.unlinkSync(link);
    fs.symlinkSync(projects["shop-b"].path, link);
    // Not added again: the project is still the folder that was added, so its running shell is the one.
    expect(await (await terminal({ sessionId: "two", runspace: "id-link" })).ask("$(pwd -P)")).toBe(projects["shop-a"].path);
    // Added again: it is the other folder now.
    projects.link = { ...projects.link, realPath: projects["shop-b"].path };
    for (const query of [{ sessionId: "two" }, { sessionId: "three" }]) {
      const other = await terminal({ ...query, runspace: "id-link" });
      expect(await other.ask("$(pwd -P)")).toBe(projects["shop-b"].path);
    }
    expect(await a.ask("$(pwd -P) $MARK")).toBe(`${projects["shop-a"].path} a`);
  });

  it("is a new one when another folder stands at the same path", async () => {
    const shop = projects["shop-a"].path;
    const old = await terminal({ sessionId: "one", ...A });
    await old.ask("$(true)");
    old.run("MARK=old");
    fs.renameSync(shop, `${shop}-moved`);
    await (await terminal({ sessionId: "one", ...A })).leave();
    // Nothing stands there: still the project's, also for a page that was opened again and has a new id.
    const still = await terminal({ sessionId: "opened-again", ...A });
    expect(await still.ask("$MARK")).toBe("old");
    fs.mkdirSync(shop);
    for (const sessionId of ["one", "opened-again", "two"]) {
      const next = await terminal({ sessionId, ...A });
      expect(await next.ask("$(pwd -P) $MARK")).toBe(`${shop} `.trim());
    }
    expect(await still.ask("$(/bin/pwd -P) $MARK")).toBe(`${shop}-moved old`); // not ended, it may hold work
  });

  it("starts none where a link leads that was changed after the project was added", async () => {
    const link = path.join(base, "link");
    fs.symlinkSync(projects["shop-b"].path, link);
    projects.link = { ...projects["shop-a"], id: "id-link", displayName: "Shop A", path: link };
    expect((await terminal({ sessionId: "one", runspace: "id-link" })).error()).toBe(
      `The path of "Shop A" leads to another folder now: ${projects["shop-b"].path}. Delete it from the list and add it again.`,
    );
  });

  it("is the one of the page's folder when another window has opened a project meanwhile", async () => {
    vi.spyOn(process, "cwd").mockReturnValue(projects["shop-a"].path);
    active = "shop-b";
    const shown = await terminal({ sessionId: "one", folder: projects["shop-a"].path });
    expect(await shown.ask("$PWD")).toBe(projects["shop-a"].path);
    const elsewhere = await terminal({ sessionId: "two", folder: base });
    expect(elsewhere.error()).toBe(`This project is not open any more: ${base}`);
    expect((await terminal({ sessionId: "three", folder: projects["shop-b"].path })).session().folder).toBe(projects["shop-b"].path);
  });

  it("nor when the page does not say the project: then the open one counts", async () => {
    active = "shop-a";
    await (await terminal({ sessionId: "forge-nxtg-forge-v3" })).leave();
    active = "shop-b";
    const b = await terminal({ sessionId: "forge-nxtg-forge-v3" });
    expect(b.session().restored).toBe(false);
    expect(await b.ask("$PWD")).toBe(projects["shop-b"].path);
  });

  it("is the old one with its text after a switch and back, and what ran there went on", async () => {
    const a = await terminal({ sessionId: "one", ...A });
    await a.ask("$(MARK=1; echo first)");
    a.run("MARK=mine; echo text-$((40+2)); for i in 1 2 3; do sleep 0.4; echo tick-$i; done");
    await until("the first text", () => a.text().includes("text-42"));
    await a.leave();
    const b = await terminal({ sessionId: "two", ...B });
    expect(await b.ask("$MARK")).toBe("");
    const back = await terminal({ sessionId: "three", ...A });
    expect(back.session()).toMatchObject({ hasText: true, folder: projects["shop-a"].path });
    await until("the old text and the rest", () => /text-42[^]*tick-1[^]*tick-2[^]*tick-3/.test(back.text()));
    expect(back.text().match(/tick-2/g)).toHaveLength(1);
    expect(back.text()).not.toContain("shop-b");
    expect(await back.ask("$MARK")).toBe("mine");
    await back.leave(); // now without a command, so there is nothing to tell
    expect((await terminal({ sessionId: "four", ...A })).session().wentOn).toBeUndefined();
  });

  it("says on return whether the command that went on still runs", async () => {
    const start = async (line: string) => {
      const a = await terminal({ sessionId: "one", ...A });
      await a.ask("$(true)");
      a.run(line);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await a.leave();
    };
    await start("sleep 60");
    const running = await terminal({ sessionId: "two", ...A });
    expect(running.session().wentOn).toBe("running");
    running.run("\u0003");
    await running.ask("$(true)");
    await running.leave();
    await start("sleep 1");
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect((await terminal({ sessionId: "one", ...A })).session()).toMatchObject({ restored: true, wentOn: "ended" });
  });

  it.each([["", "without a command"], ["sleep 60", "with a running command"]])("stays while a window is open and ends some time after the last one, %j %s", async (command) => {
    const a = await terminal({ sessionId: "one", ...A });
    const shell = Number(await a.ask("$$"));
    if (command) a.run(command);
    await a.leave();
    await new Promise((resolve) => setTimeout(resolve, 4_500));
    expect(alive(shell)).toBe(true); // a window is open, on another project or page
    windowOpen = false;
    const from = (windowGone = Date.now());
    await until("the end of the shell", () => !alive(shell));
    expect(Date.now() - from).toBeGreaterThan(2_900);
  });

  // NEXUS: GoPMO 1.18.7.7.46.
  it("is a new one in a start folder that was deleted and made again, without a place in the list", async () => {
    const start = projects["shop-a"].path;
    vi.spyOn(process, "cwd").mockReturnValue(start);
    const before = await terminal({ sessionId: "one" });
    const old = await before.ask("$$");
    await before.leave();
    fs.renameSync(start, `${start}-old`);
    fs.mkdirSync(start);
    const after = await terminal({ sessionId: "two" });
    expect(await after.ask("$$")).not.toBe(old);
    after.run("touch made-here");
    await until("the file in the new folder", () => fs.existsSync(path.join(start, "made-here")));
  });

  it("is the same one before and after the start folder is put into the list", async () => {
    vi.spyOn(process, "cwd").mockReturnValue(projects["shop-a"].path);
    const before = await terminal({ sessionId: "one" });
    await before.ask("$(true)");
    before.run("MARK=kept");
    await before.leave();
    const after = await terminal({ sessionId: "two", ...A });
    expect(await after.ask("$MARK")).toBe("kept");
  });

  it("is a new one after the person has ended it, also in a folder that is not in the list", async () => {
    vi.spyOn(process, "cwd").mockReturnValue(projects["shop-a"].path);
    const first = await terminal({ sessionId: "one" });
    await first.ask("$PWD");
    first.run("exit");
    await until("the end of the connection", () => first.ws.readyState === WebSocket.CLOSED);
    const next = await terminal({ sessionId: "two" });
    expect(next.session().hasText).toBe(false);
    expect(await next.ask("$PWD")).toBe(projects["shop-a"].path);
    // Nothing of the ended one is left that could end this one.
    windowOpen = false;
    windowGone = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    expect(await next.ask("$PWD")).toBe(projects["shop-a"].path);
  });

  it("is not given for a project that does not exist, also not to a known session", async () => {
    await (await terminal({ sessionId: "one", ...A })).leave();
    expect((await terminal({ sessionId: "one", runspace: "gone" })).error()).toBe("Runspace not found: gone");
  });
});
