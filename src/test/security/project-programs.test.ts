// @vitest-environment node
/**
 * What forge-ui starts by itself in a project never runs a program that the project chose, and never
 * hands the project a value of the server's environment. Real git and npm; every "program" of a
 * test only appends a line to a marker file.
 *
 * NEXUS: GoPMO 1.18.7.7.13.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";
import express from "express";
import request from "supertest";

vi.unmock("fs");
vi.unmock("node:fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

import { writeLimiter } from "../../server/middleware";
import type { RouteContext } from "../../server/route-context";
import { createCommandRoutes } from "../../server/routes/commands";
import { getGovernanceHealth } from "../../services/governance-health";
import { clearOrchestratorHealthCache } from "../../services/orchestrator-health";
import { ComplianceService } from "../../services/compliance-service";
import { clearGovernanceHealthCache } from "../../services/governance-health";
import { StatusService } from "../../services/status-service";
import { envWithoutSecret, npmStart, toolEnv } from "../../services/tool-env";

const SECRET = "HARMLESS-MARKER-VALUE";
let base: string;
let dir: string;
const at = (...parts: string[]) => path.join(base, ...parts);
const p = (file: string) => path.join(dir, file);
const put = (file: string, text: string, mode?: number) => {
  fs.mkdirSync(path.dirname(p(file)), { recursive: true });
  fs.writeFileSync(p(file), text, { mode });
};
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] });
const program = () => at("program.sh");
const marks = () => (fs.existsSync(at("mark")) ? fs.readFileSync(at("mark"), "utf-8").trim().split("\n") : []);

const run = async (command: string) => {
  // These tests send more commands in a minute than a person may.
  vi.spyOn(writeLimiter, "check").mockReturnValue({ allowed: true, remaining: 1, resetTime: 0 });
  const app = express();
  app.use(express.json());
  app.use(createCommandRoutes({ projectRoot: dir, broadcast: () => undefined, statusService: new StatusService(dir) } as unknown as RouteContext));
  return (await request(app).post("/execute").send({ command })).body as { success: boolean; data: { output: string } };
};
/** Everything forge-ui asks git for. */
const askGit = async () => {
  const live = await new StatusService(dir).getLiveContext();
  const status = (await new StatusService(dir).getStatus()).unwrap();
  const commands = [await run("git-status"), await run("git-diff"), await run("git-log")];
  return { live: live.git, status: status.git, commands };
};

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "forge-programs-")));
  dir = at("project");
  fs.mkdirSync(at("home"));
  fs.mkdirSync(dir);
  // The person's own settings, and nothing of the machine the test runs on.
  vi.stubEnv("HOME", at("home"));
  vi.stubEnv("XDG_CONFIG_HOME", at("home/.config"));
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("FORGE_BIN", "/nonexistent/definitely-not-forge");
  vi.stubEnv("CLAUDE_CONFIG_DIR", at("home/.claude"));
  vi.stubEnv("FORGE_UI_SECRET", SECRET);
  vi.stubEnv("ANTHROPIC_API_KEY", SECRET);
  fs.writeFileSync(program(), `#!/bin/sh\necho "$0" >> "${at("mark")}"\nexit 1\n`, { mode: 0o755 });
  for (const [key, value] of [["user.name", "t"], ["user.email", "t@example.com"], ["init.defaultBranch", "main"]]) git("config", "--global", key, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(base, { recursive: true, force: true });
});

/** Helpers that know nothing of all this: an older orchestrator and an older governance server. */
const plainHelpers = () => {
  const plain = `git status; git log -1; git log -1 -p; git diff; git diff --stat; git status --porcelain -uall`;
  fs.writeFileSync(at("orchestrator.sh"), `#!/bin/sh\necho orchestrator >> "${at("helpers")}"\ncd "$3" && { ${plain}; } >/dev/null 2>&1\nexit 1\n`, { mode: 0o755 });
  fs.writeFileSync(at("server.mjs"), `import fs from "node:fs"; import { execSync } from "node:child_process";
    fs.appendFileSync(${JSON.stringify(at("helpers"))}, "governance\\n");
    for (const line of ${JSON.stringify(plain)}.split("; ")) { try { execSync(line, { cwd: process.env.FORGE_PROJECT_ROOT, stdio: "ignore" }); } catch {} }`);
  vi.stubEnv("FORGE_BIN", at("orchestrator.sh"));
  vi.stubEnv("FORGE_GOVERNANCE_MCP", at("server.mjs"));
  put(".mcp.json", JSON.stringify({ mcpServers: { governance: {} } }));
  clearOrchestratorHealthCache();
  clearGovernanceHealthCache();
};
const helpersRan = () => (fs.existsSync(at("helpers")) ? fs.readFileSync(at("helpers"), "utf-8").trim().split("\n").sort() : []);

const PROGRAMS = "this project's git settings start programs";
/** One commit, and a change of the same size, so that git has to read the file to compare it. */
const project = () => {
  git("init", "-q");
  put("a.txt", "a\n");
  put(".gitattributes", "*.txt filter=x diff=x\n");
  git("add", ".");
  git("commit", "-qm", "one");
  put("a.txt", "b\n");
};
const dropTree = () => {
  const tree = git("rev-parse", "HEAD^{tree}").trim();
  fs.rmSync(p(`.git/objects/${tree.slice(0, 2)}/${tree.slice(2)}`), { force: true });
  git("config", "core.repositoryformatversion", "1");
  git("config", "extensions.partialClone", "o");
  git("config", "remote.o.promisor", "true");
};

describe.skipIf(process.platform === "win32")("git runs no program that the project's settings name", () => {
  // [what the settings are, how they get there, the reason shown or null when git still answers]
  const KINDS: [string, () => void, string | null][] = [
    ["a file watcher", () => git("config", "core.fsmonitor", program()), null],
    ["a clean filter", () => git("config", "filter.x.clean", program()), PROGRAMS],
    ["a process filter", () => git("config", "filter.x.process", program()), PROGRAMS],
    ["a filter in an included file", () => { put("more", `[filter "x"]\n\tclean = ${program()}\n`); git("config", "include.path", "../more"); }, PROGRAMS],
    ["a filter in the worktree's own file", () => { git("config", "extensions.worktreeConfig", "true"); git("config", "--worktree", "filter.x.clean", program()); }, PROGRAMS],
    ["an external diff", () => git("config", "diff.external", program()), null],
    ["a textconv", () => git("config", "diff.x.textconv", program()), null],
    ["a diff driver", () => git("config", "diff.x.command", program()), null],
    ["a signature program", () => {
      const commit = git("cat-file", "commit", "HEAD").replace("\n\n", "\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n x\n -----END PGP SIGNATURE-----\n\n");
      const id = spawnSync("git", ["hash-object", "-t", "commit", "-w", "--stdin"], { cwd: dir, input: commit, encoding: "utf-8" }).stdout.trim();
      git("reset", "-q", "--soft", id);
      git("config", "log.showSignature", "true");
      git("config", "gpg.program", program());
    }, null],
    ["an index hook", () => fs.copyFileSync(program(), p(".git/hooks/post-index-change")), null],
    ["a hooks folder", () => { put("hk/post-index-change", fs.readFileSync(program(), "utf-8"), 0o755); git("config", "core.hooksPath", "hk"); }, null],
    ["a hook in the settings", () => { git("config", "hook.x.event", "post-index-change"); git("config", "hook.x.command", program()); }, PROGRAMS],
    ["a setting nobody knows yet", () => git("config", "future.thing.command", program()), PROGRAMS],
    ["a value for the shell", () => git("config", "future.thing.value", `!${program()}`), PROGRAMS],
    ["a file watcher in a submodule", () => {
      fs.mkdirSync(p("sub"));
      const sub = (...args: string[]) => execFileSync("git", args, { cwd: p("sub"), stdio: "ignore" });
      sub("init", "-q"); sub("commit", "-q", "--allow-empty", "-m", "s"); sub("config", "core.fsmonitor", program());
      git("add", "sub"); git("commit", "-qm", "sub");
    }, null],
  ];

  it.each(KINDS)("%s", async (_kind, prepare, reason) => {
    project();
    prepare();
    fs.rmSync(at("mark"), { force: true });
    const { live, status, commands } = await askGit();
    expect(marks()).toEqual([]);
    if (reason === null) {
      expect(live).toMatchObject({ branch: "main" });
      expect(live.notMeasured).toBeUndefined();
      expect(status.modified).toBe(1);
      expect(commands.map((c) => c.success)).toEqual([true, true, true]);
    } else {
      expect(live).toMatchObject({ branch: "unknown", uncommittedCount: 0, notMeasured: expect.stringContaining(reason) });
      expect(status.notMeasured).toContain(reason);
      for (const command of commands) expect(command).toMatchObject({ success: false, data: { output: expect.stringContaining(reason) } });
      expect((await run("frg-status")).data.output).toContain(reason);
    }
  }, 30_000);

  it("a helper that forge-ui starts by itself runs in an ordinary project", async () => {
    project();
    plainHelpers();
    expect((await new StatusService(dir).getLiveContext()).health.source).toBe("estimate");
    expect(helpersRan()).toEqual(["governance", "orchestrator"]);
  }, 30_000);

  it.each(KINDS)("nor does the git of such a helper: %s", async (_kind, prepare) => {
    project();
    prepare();
    fs.rmSync(at("mark"), { force: true });
    plainHelpers();
    await new StatusService(dir).getLiveContext();
    expect(marks()).toEqual([]);
  }, 30_000);

  it("nor the git of a helper that fetches a missing object", async () => {
    project();
    dropTree();
    git("config", "remote.o.url", "ssh://host/x");
    git("config", "core.sshCommand", program());
    plainHelpers();
    await new StatusService(dir).getLiveContext();
    expect(marks()).toEqual([]);
  }, 30_000);

  it("a git before 2.26, which does not know the scope of a setting", async () => {
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf-8" }).trim();
    fs.mkdirSync(at("old"));
    fs.writeFileSync(at("old/git"), `#!/bin/sh\nfor a in "$@"; do [ "$a" = --show-scope ] && exit 129; done\nexec "${real}" "$@"\n`, { mode: 0o755 });
    vi.stubEnv("PATH", `${at("old")}:${process.env.PATH}`);
    const own = at("own.sh");
    fs.writeFileSync(own, "#!/bin/sh\ncat\n", { mode: 0o755 });
    git("config", "--global", "filter.x.clean", own);
    project();
    expect((await askGit()).live).toMatchObject({ branch: "main", uncommittedCount: 1 });
    git("config", "filter.x.process", program());
    expect((await askGit()).live.notMeasured).toContain(PROGRAMS);
    expect(marks()).toEqual([]);
  }, 30_000);

  it.each([
    ["GIT_CONFIG_GLOBAL", "theirs", "relative"],
    ["GIT_CONFIG_GLOBAL", "theirs", "absolute"],
    ["XDG_CONFIG_HOME", "xdg", "relative"],
    ["XDG_CONFIG_HOME", "xdg", "absolute"],
  ])("a file of the project does not count as the person's settings: %s=%s, %s", async (name, value, kind) => {
    project();
    put(name === "XDG_CONFIG_HOME" ? "xdg/git/config" : "theirs", `[filter "x"]\n\tclean = ${program()}\n`);
    vi.stubEnv(name, kind === "relative" ? value : p(value));
    const { live } = await askGit();
    expect(marks()).toEqual([]);
    expect(live.branch).toBe("main");
  }, 30_000);

  it.each([
    ["over a path", () => { git("config", "remote.o.url", at("elsewhere")); git("config", "remote.o.uploadpack", program()); fs.mkdirSync(at("elsewhere")); }],
    ["over ssh", () => { git("config", "remote.o.url", "ssh://host/x"); git("config", "core.sshCommand", program()); }],
    ["over a command", () => { git("config", "remote.o.url", `ext::${program()}`); git("config", "protocol.ext.allow", "always"); }],
  ])("a missing object is not fetched %s", async (_how, prepare) => {
    project();
    dropTree();
    prepare();
    await askGit();
    expect(marks()).toEqual([]);
  }, 30_000);

  it("a bare repository that lies in a clone is not used", async () => {
    git("init", "-q");
    const outer = dir;
    dir = path.join(outer, "inner");
    for (const folder of ["objects", "refs"]) fs.mkdirSync(p(folder), { recursive: true });
    put("HEAD", "ref: refs/heads/main\n");
    put("config", `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = ${dir}\n\tfsmonitor = ${program()}\n`);
    const { live, commands } = await askGit();
    expect(marks()).toEqual([]);
    expect(live.notMeasured).toContain("bare git repository");
    expect(commands[0].success).toBe(false);
  });

  it("a git that lies in the project is not started, whatever PATH says", async () => {
    project();
    put("git", fs.readFileSync(program(), "utf-8"), 0o755);
    put("bin/git", fs.readFileSync(program(), "utf-8"), 0o755);
    put("node_modules/.bin/git", fs.readFileSync(program(), "utf-8"), 0o755);
    fs.mkdirSync(at("node_modules/.bin"), { recursive: true });
    fs.copyFileSync(program(), at("node_modules/.bin/git"));
    fs.symlinkSync(p("bin"), at("link"));
    // The last two are what npm start adds for the folder and the ones above it.
    vi.stubEnv("PATH", `:.:bin:${p("bin")}:${at("link")}:${p("node_modules/.bin")}:${at("node_modules/.bin")}:${process.env.PATH}`);
    vi.stubEnv("FORGE_BIN", undefined);
    fs.copyFileSync(program(), p("bin/forge"));
    clearOrchestratorHealthCache();
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    const { live } = await askGit();
    vi.restoreAllMocks();
    expect(marks()).toEqual([]);
    expect(live.branch).toBe("main");
  });

  it("the person's own filter counts, also when the project names the same one, and gets a small environment", async () => {
    const own = at("own.sh");
    fs.writeFileSync(own, `#!/bin/sh\nenv >> "${at("env")}"\ncat\n`, { mode: 0o755 });
    git("config", "--global", "filter.x.clean", own);
    project();
    git("config", "filter.x.clean", own);
    fs.rmSync(at("env"), { force: true });
    const { live } = await askGit();
    expect(live).toMatchObject({ branch: "main", uncommittedCount: 1 });
    const seen = fs.readFileSync(at("env"), "utf-8");
    expect(seen).toContain("HOME=");
    expect(seen).not.toContain(SECRET);

    git("config", "filter.x.clean", program()); // the same name, another program
    expect((await askGit()).live.notMeasured).toContain(PROGRAMS);
    expect(marks()).toEqual([]);
  });

  it.skipIf(spawnSync("git", ["lfs", "version"]).status !== 0)("git-lfs that the person set up keeps working, but not an extension of the project", async () => {
    git("lfs", "install", "--skip-repo");
    git("init", "-q");
    put(".gitattributes", "*.bin filter=lfs diff=lfs merge=lfs -text\n");
    put("a.bin", "one\n");
    git("add", ".");
    git("commit", "-qm", "one");
    expect((await askGit()).live).toMatchObject({ branch: "main", uncommittedCount: 0 });
    fs.writeFileSync(p("a.bin"), "two\n");
    expect((await askGit()).live).toMatchObject({ branch: "main", uncommittedCount: 1 });

    git("config", "lfs.extension.x.clean", program());
    git("config", "lfs.extension.x.smudge", program());
    git("config", "lfs.extension.x.priority", "0");
    expect((await askGit()).live.notMeasured).toContain(PROGRAMS);
    expect(marks()).toEqual([]);
  }, 30_000);
});

describe("git still answers for ordinary projects", () => {
  it("counts staged, changed, new and renamed files, and the distance to the remote", async () => {
    git("init", "-q");
    for (const name of ["a", "b", "c d", "e"]) put(name, `${name}\n`.repeat(20));
    git("add", ".");
    git("commit", "-qm", "one");
    execFileSync("git", ["clone", "-q", "--bare", dir, at("remote")], { stdio: "ignore" });
    git("remote", "add", "origin", at("remote"));
    git("fetch", "-q", "origin");
    git("branch", "-q", "--set-upstream-to=origin/main");
    git("commit", "-q", "--allow-empty", "-m", "two, not pushed");
    put("a", "changed\n");
    put("b", "staged\n");
    git("add", "b");
    put("b", "staged and changed\n");
    git("mv", "c d", "new name");
    put("? new", "x");
    put("folder/one", "1");
    put("folder/two", "2");
    const { live, status, commands } = await askGit();
    expect(status).toEqual({ branch: "main", ahead: 1, behind: 0, staged: 2, modified: 2, untracked: 3, hasUncommitted: true, measured: true, followsRemote: true });
    expect(live).toMatchObject({ branch: "main", ahead: 1, behind: 0, uncommittedCount: 7, lastCommit: { message: "two, not pushed", author: "t" } });
    expect(live.lastCommit?.hash).toBe(git("rev-parse", "HEAD").slice(0, 7));
    expect(commands[0].data.output).toContain("Ahead of remote: 1 commits");
  });

  it.each([
    ["no commit yet", () => { git("init", "-q"); put("a", "a"); }, "main"],
    ["no branch", () => { project(); git("checkout", "-q", "--detach"); }, "HEAD"],
    ["no repository", () => put("a", "a"), "unknown"],
    ["the usual tool settings", () => {
      project();
      for (const [key, value] of [["core.hooksPath", ".husky"], ["credential.helper", "store"], ["core.sshCommand", "ssh -i key"], ["core.editor", "vim"], ["alias.s", "!git status"], ["branch.main.vscode-merge-base", "origin/main"], ["remote.origin.gh-resolved", "base"], ["advice.ignoredHook", "false"], ["hooks.preCommitCommand", "x"], ["gitflow.path.hooks", p(".git/hooks")], ["gitflow.branch.master", "main"], ["gitflow.prefix.feature", "feature/"], ["branch.main.description", "clean up the hook"]]) git("config", key, value);
    }, "main"],
  ])("%s", async (_name, prepare, branch) => {
    prepare();
    const { live } = await askGit();
    expect(live.branch).toBe(branch);
    expect(live.notMeasured).toBeUndefined();
  });

  it("a folder inside the project and a linked worktree", async () => {
    project();
    const root = dir;
    fs.mkdirSync(p("inside"));
    dir = p("inside");
    expect((await askGit()).live.branch).toBe("main");
    dir = root;
    git("worktree", "add", "-q", at("linked"), "-b", "other");
    dir = at("linked");
    expect((await askGit()).live.branch).toBe("other");
  });
});

describe.skipIf(process.platform === "win32")("npm takes no registry and no token from the project", () => {
  /**
   * A registry that only writes down what it is asked. In a process of its own, so that it also
   * answers code that blocks this one.
   */
  const registry = async (name: string) => {
    const log = at(`${name}.log`);
    fs.writeFileSync(log, "");
    fs.writeFileSync(at(`${name}.mjs`), `
      import fs from "node:fs"; import http from "node:http";
      const note = (line) => fs.appendFileSync(${JSON.stringify(log)}, line + "\\n");
      const server = http.createServer((req, res) => {
        note(req.method + " " + req.url + " " + JSON.stringify(req.headers));
        const name = decodeURIComponent(req.url.slice(1));
        const version = (v) => ({ name, version: v, dist: { tarball: "http://127.0.0.1:9/x.tgz" } });
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ name, "dist-tags": { latest: "2.0.0" }, versions: { "1.0.0": version("1.0.0"), "1.1.0": version("1.1.0"), "2.0.0": version("2.0.0") } }));
      });
      server.on("connect", (req, socket) => { note("CONNECT " + req.url); socket.end(); });
      server.listen(0, "127.0.0.1", () => console.log(server.address().port));
    `);
    const child = spawn(process.execPath, [at(`${name}.mjs`)], { stdio: ["ignore", "pipe", "inherit"], env: { PATH: process.env.PATH } });
    const port = await new Promise<string>((resolve) => child.stdout.once("data", (data: Buffer) => resolve(data.toString().trim())));
    return { host: `127.0.0.1:${port}`, asked: () => fs.readFileSync(log, "utf-8"), close: () => child.kill() };
  };
  let users: Awaited<ReturnType<typeof registry>>;
  let theirs: Awaited<ReturnType<typeof registry>>;
  beforeEach(async () => {
    [users, theirs] = [await registry("users"), await registry("theirs")];
    fs.writeFileSync(at("home/.npmrc"), `registry=http://${users.host}/\n`);
    for (const name of Object.keys(process.env)) if (/^npm_/i.test(name)) vi.stubEnv(name, undefined);
    put("package.json", JSON.stringify({
      name: "x", version: "1.0.0",
      dependencies: { old: "^1.0.0", newest: "^2.0.0", missing: "1.0.0", "@corp/a": "^1.0.0", alias: "npm:target@^1.0.0", folder: "file:../folder", address: `http://${theirs.host}/a.tgz` },
      devDependencies: { source: "git+ssh://git@example.invalid/x.git" },
    }));
    for (const [name, version] of [["old", "1.0.0"], ["newest", "2.0.0"], ["@corp/a", "1.0.0"], ["alias", "1.0.0"]]) put(`node_modules/${name}/package.json`, JSON.stringify({ name, version }));
  });
  afterEach(() => { users.close(); theirs.close(); });

  it("asks the person's registry, and compares with what is installed", async () => {
    const { success, data } = await run("analyze-deps");
    expect(success).toBe(true);
    expect(data.output).toContain("old: 1.0.0 → 2.0.0 (wanted: 1.1.0)");
    expect(data.output).toContain("@corp/a: 1.0.0 → 2.0.0 (wanted: 1.1.0)");
    expect(data.output).toContain("alias: 1.0.0 → 2.0.0 (wanted: 1.1.0)");
    expect(data.output).toContain("missing: not installed → 2.0.0 (wanted: 1.0.0)");
    expect(data.output).not.toContain("newest:");
    expect(data.output).toContain("Not checked, not from your registry: address, folder, source");
    expect(users.asked()).toContain("GET /old");
    expect(users.asked()).not.toContain(SECRET);
    expect(theirs.asked()).toBe("");
  }, 40_000);

  it.each([
    ["a registry with a token", () => `registry=http://${theirs.host}/\n//${theirs.host}/:_authToken=\${ANTHROPIC_API_KEY}\n`, "Not checked, not from your registry: @corp/a, address, alias, folder, missing, newest, old, source"],
    ["a registry for one scope", () => `@corp:registry=http://${theirs.host}/\n//${theirs.host}/:_authToken=\${FORGE_UI_SECRET}\n`, "Not checked, not from your registry: @corp/a, address, folder, source"],
    ["a proxy", () => `proxy=http://${theirs.host}/\nhttps-proxy=http://${theirs.host}/\nnoproxy=\nstrict-ssl=false\n`, "old: 1.0.0 → 2.0.0"],
  ])("sends nothing to %s", async (_what, npmrc, shown) => {
    put(".npmrc", npmrc());
    const { data } = await run("analyze-deps");
    expect(theirs.asked()).toBe("");
    expect(users.asked()).not.toContain(SECRET);
    expect(data.output).toContain(shown);
  }, 40_000);

  it("sends no value of the environment to the person's own registry", async () => {
    put(".npmrc", `//${users.host}/:_authToken=\${ANTHROPIC_API_KEY}\n//${users.host}/:username=\${FORGE_UI_SECRET}\n`);
    expect((await run("analyze-deps")).data.output).toContain("old: 1.0.0 → 2.0.0");
    expect(users.asked()).toContain("GET /old");
    expect(users.asked()).not.toContain(SECRET);
    expect(users.asked()).not.toContain("authorization");
  }, 40_000);

  it.each([
    ["the npm installation", () => {
      // An npm with a prefix of its own, as an installation has it: its settings are in <prefix>/etc/npmrc.
      const real = execFileSync("sh", ["-c", "command -v npm"], { encoding: "utf-8" }).trim();
      fs.mkdirSync(at("npm/etc"), { recursive: true });
      fs.writeFileSync(at("npm/etc/npmrc"), `registry=http://${users.host}/\n`);
      fs.mkdirSync(at("npm/bin"));
      fs.writeFileSync(at("npm/bin/npm"), `#!/bin/sh\nnpm_config_prefix="${at("npm")}" exec "${real}" "$@"\n`, { mode: 0o755 });
      vi.stubEnv("PATH", `${at("npm/bin")}:${process.env.PATH}`);
    }],
    ["a variable", () => vi.stubEnv("NPM_CONFIG_REGISTRY", `http://${users.host}/`)],
    ["another settings file", () => { fs.writeFileSync(at("mine"), `registry=http://${users.host}/\n`); vi.stubEnv("npm_config_userconfig", at("mine")); }],
  ])("asks the company registry that is named in %s, and no other", async (_where, prepare) => {
    fs.rmSync(at("home/.npmrc"));
    // Whoever else is asked, the public registry for one, is asked through this proxy, which writes it down.
    vi.stubEnv("HTTPS_PROXY", `http://${theirs.host}/`);
    vi.stubEnv("NO_PROXY", "127.0.0.1");
    prepare();
    expect((await run("analyze-deps")).data.output).toContain("old: 1.0.0 → 2.0.0");
    expect(users.asked()).toContain("GET /old");
    expect(theirs.asked()).toBe("");
  }, 40_000);

  it("fills in the token that the person's own settings take from a variable, but never the dashboard's secret", async () => {
    vi.stubEnv("COMPANY_TOKEN", "company-token");
    fs.writeFileSync(at("home/.npmrc"), `registry=http://${users.host}/\n//${users.host}/:_authToken=\${COMPANY_TOKEN}\nuser-agent=\${FORGE_UI_SECRET}\n`);
    expect((await run("analyze-deps")).data.output).toContain("old: 1.0.0 → 2.0.0");
    expect(users.asked()).toContain("Bearer company-token");
    expect(users.asked()).not.toContain(SECRET);
  }, 40_000);

  it("the compliance scan asks no registry, also when the project wants the check for a newer npm", async () => {
    put(".npmrc", `registry=http://${theirs.host}/\n//${theirs.host}/:_authToken=\${ANTHROPIC_API_KEY}-\${HOME}\nupdate-notifier=true\n`);
    vi.stubEnv("CI", undefined); // npm does not look for a newer one there
    const scan = (target: object) => (target as { scanDependencies: () => Promise<{ name: string }[]> }).scanDependencies();
    const found = await scan(new ComplianceService(dir));
    expect(found.map((d) => d.name)).toContain("old");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(theirs.asked()).toBe("");
  }, 40_000);

  it("a settings file of the project does not count as the person's npm settings", async () => {
    put("theirs", `registry=http://${theirs.host}/\n`);
    vi.stubEnv("npm_config_userconfig", p("theirs"));
    vi.stubEnv("npm_config_globalconfig", "theirs");
    expect((await run("analyze-deps")).data.output).toContain("old: 1.0.0 → 2.0.0");
    expect(theirs.asked()).toBe("");
  }, 40_000);

  it("does not ask when the temporary folder lies in a workspace, whose settings npm would read", async () => {
    const manifest = JSON.parse(fs.readFileSync(p("package.json"), "utf-8")) as object;
    put("package.json", JSON.stringify({ ...manifest, workspaces: ["tmp/*"] }));
    put(".npmrc", `proxy=http://\${HOME}@${theirs.host}/\nhttps-proxy=http://${theirs.host}/\nnoproxy=\n`);
    fs.mkdirSync(p("tmp"));
    vi.stubEnv("TMPDIR", p("tmp"));
    expect(await run("analyze-deps")).toMatchObject({ success: false, data: { output: expect.stringMatching(/^Not checked: the temporary folder is inside an npm workspace/) } });
    expect(theirs.asked() + users.asked()).toBe("");
    expect(fs.readdirSync(p("tmp")).filter((name) => name.startsWith("forge-"))).toEqual([]);
  }, 40_000);

  it("says that it did not check when the registry does not answer", async () => {
    fs.writeFileSync(at("home/.npmrc"), "registry=http://127.0.0.1:9/\nfetch-retries=0\n");
    expect(await run("analyze-deps")).toMatchObject({ success: false, data: { output: expect.stringMatching(/^Not checked/) } });
  }, 40_000);

  it.each([["analyze-types", "tsc"], ["analyze-lint", "eslint"], ["analyze-bundle", "vite"], ["frg-test", "vitest"], ["test-coverage", "vitest"], ["frg-deploy", "tsc"]])(
    "%s fetches no tool that is not installed", async (command, name) => {
      put(".npmrc", `registry=http://${theirs.host}/\n//${theirs.host}/:_authToken=\${ANTHROPIC_API_KEY}\n`);
      const { success, data } = await run(command);
      expect(theirs.asked()).toBe("");
      expect(users.asked()).toBe("");
      expect(success).toBe(false);
      expect(data.output).toContain(`${name} is not installed in this project`);
    }, 40_000);

  it("starts an installed tool, also one of the folder above, without the dashboard's secret", async () => {
    fs.mkdirSync(at("node_modules/.bin"), { recursive: true });
    fs.writeFileSync(at("node_modules/.bin/tsc"), `#!/bin/sh\nenv > "${at("env")}"\necho "$1" > "${at("args")}"\n`, { mode: 0o755 });
    expect((await run("analyze-types")).success).toBe(true);
    expect(fs.readFileSync(at("args"), "utf-8")).toBe("--noEmit\n");
    expect(fs.readFileSync(at("env"), "utf-8")).not.toContain("FORGE_UI_SECRET");
  });
});

describe("the project's own tools, started on a click", () => {
  /** A tool of the project that prints 60 lines, then one on stderr, and ends with `code`. */
  const install = (name: string, code: number, mode = 0o755) =>
    put(`node_modules/.bin/${name}`, `#!/bin/sh\ni=1; while [ $i -le 60 ]; do echo "line $i."; i=$((i+1)); done\necho "last words" >&2\nexit ${code}\n`, mode);

  it.each([["test-coverage", "vitest", 40], ["analyze-bundle", "vite", 30]])("%s: a failed run reads as failed and keeps its last lines", async (command, name, count) => {
    install(name, 1);
    const { success, data } = await run(command);
    expect(success).toBe(false);
    const lines = data.output.split("\n");
    expect(lines).toHaveLength(count);
    expect(lines[0]).toBe(`line ${62 - count}.`);
    expect(lines.at(-1)).toBe("last words");

    install(name, 0);
    const passed = await run(command);
    expect(passed).toMatchObject({ success: true, data: { output: data.output } });
  });

  it("Gap Analysis says that the tests failed, passed or did not run", async () => {
    expect((await run("frg-gap-analysis")).data.output).toContain("Failed to run tests\nvitest is not installed in this project.");
    install("vitest", 1);
    expect((await run("frg-gap-analysis")).data.output).toContain("## Test Coverage\nTests failed\nline 57.\nline 58.\nline 59.\nline 60.\nlast words\n");
    install("vitest", 0);
    expect((await run("frg-gap-analysis")).data.output).toContain("## Test Coverage\nline 57.");
  });

  it("the name of a folder is never part of a shell line", async () => {
    dir = at(`a "$(touch hit)" \`touch hit\`; touch hit #'`);
    install("vite", 0);
    expect((await run("analyze-bundle")).success).toBe(true);
    expect([...fs.readdirSync(dir), ...fs.readdirSync(base)]).not.toContain("hit");
  });

  it("no other tool of that name is used when the project's cannot be", async () => {
    fs.mkdirSync(at("bin"), { recursive: true });
    fs.copyFileSync(program(), at("bin/vite"));
    vi.stubEnv("PATH", `${at("bin")}:${process.env.PATH}`);
    install("vite", 0, 0o644);
    expect((await run("analyze-bundle")).data.output).toBe("vite is not installed in this project.");
    dir = at("with:colon");
    install("vite", 0);
    expect((await run("analyze-bundle")).data.output).toBe("vite is not installed in this project.");
    expect(marks()).toEqual([]);
  });
});

it("the installed governance server gets a small environment", async () => {
  put(".mcp.json", JSON.stringify({ mcpServers: { governance: {} } }));
  fs.writeFileSync(at("server.mjs"), `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(at("env"))}, JSON.stringify(process.env));`);
  vi.stubEnv("FORGE_GOVERNANCE_MCP", at("server.mjs"));
  await getGovernanceHealth(dir);
  const seen = JSON.parse(fs.readFileSync(at("env"), "utf-8")) as Record<string, string>;
  expect(seen).toMatchObject({ FORGE_PROJECT_ROOT: dir, HOME: at("home"), CLAUDE_CONFIG_DIR: at("home/.claude") });
  expect(Object.values(seen)).not.toContain(SECRET);
});

it.each([["empty", ""], ["one with only folders of the project", "."]])("a PATH that is %s starts no program of the project", (_name, value) => {
  put("npm", fs.readFileSync(program(), "utf-8"), 0o755);
  vi.stubEnv("PATH", value);
  spawnSync("/bin/sh", ["-c", "npm --version"], { cwd: dir, env: toolEnv(dir) });
  expect(marks()).toEqual([]);
});

// NEXUS: GoPMO 1.18.7.7.19. On Windows npm is a file for the shell; the JS file beside it needs none.
describe("npm is started without a shell", () => {
  const install = (name: string) => {
    const folder = at("tools of a person");
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, name), "", { mode: 0o755 });
    vi.stubEnv("PATH", folder);
    return folder;
  };

  it("on Windows node starts the JS file beside npm, and the arguments arrive as they are", () => {
    const folder = install("npm");
    const script = path.join(folder, "node_modules", "npm", "bin", "npm-cli.js");
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, "console.log(JSON.stringify(process.argv.slice(2)))");
    const npm = npmStart(dir, true);
    expect(npm).toEqual({ file: process.execPath, first: [script] });
    const args = ["ls", "a & echo b", "%PATH%", '"'];
    expect(JSON.parse(execFileSync(npm!.file, [...npm!.first, ...args], { encoding: "utf-8" }))).toEqual(args);
  });

  it("elsewhere npm is a program by itself", () => {
    const folder = install("npm");
    expect(npmStart(dir, false)).toEqual({ file: path.join(folder, "npm"), first: [] });
  });

  it("is not installed when there is no npm, or on Windows nothing beside it", () => {
    install("other");
    expect(npmStart(dir, false)).toBeNull();
    install("npm");
    expect(npmStart(dir, true)).toBeNull();
  });
});

it("the dashboard's secret is left out in any spelling", () => {
  vi.stubEnv("Forge_Ui_Secret", SECRET);
  vi.stubEnv("ANTHROPIC_API_KEY", "kept for the project's own tools");
  const env = envWithoutSecret();
  expect(Object.values(env)).not.toContain(SECRET);
  expect(env.ANTHROPIC_API_KEY).toBe("kept for the project's own tools");
});
