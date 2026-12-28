// @vitest-environment node
/**
 * Command-injection calibration. NEXUS: DIRECTIVE-NXTG-20260718-17, forge-pm
 * rulings 65402e5e and al 00:21Z.
 *
 * Calibration removed the false positives (literal commands, argument arrays,
 * RegExp.exec, method names, the scanner's own file). These tests hold the
 * other half: every shape that lets request input reach a shell is still
 * CRITICAL (red control ii), and a waiver covers only its own symbol.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

vi.unmock("fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
const os = await vi.importActual<typeof import("node:os")>("node:os");
const path = await vi.importActual<typeof import("node:path")>("node:path");

const {
  SecurityAuditor,
  classifyProcessCall,
  isLiteralString,
  processCallContext,
  splitTopLevel,
  symbolLineRange,
} = await import("../reports/security-audit");

/** Lines that MUST be CRITICAL. Each puts request input where a shell parses it. */
const INJECTIONS = [
  'import { exec, execSync, spawn } from "child_process";',
  'import * as cp from "node:child_process";',
  'import { exec as sh } from "child_process";',
  'import { promisify } from "util";',
  "const run = promisify(exec);",
  "export function handler(req: any) {",
  "  exec(`ls ${req.query.dir}`);", // INJ template
  '  execSync("cat " + req.body.file);', // INJ concatenation
  '  spawn("sh", ["-c", req.body.cmd]);', // INJ shell -c
  "  spawn(req.body.cmd, { shell: true });", // INJ shell option
  "  execSync(", // INJ argument on the next line
  "    `git log ${req.query.ref}`,",
  "  );",
  "  run(req.body.cmd);", // INJ promisified alias
  "  cp.exec(req.body.cmd);", // INJ namespace import
  '  require("child_process").execSync(req.body.cmd);', // INJ inline require
  "  sh(req.body.x);", // INJ renamed import
  "  eval(req.body.code);", // INJ eval
  "}",
];

/**
 * Shapes the independent review found the first calibration missed (some were
 * caught by the old rule). Every line marked INJ must be CRITICAL, and only those.
 */
const REVIEW_SHAPES = [
  'import { exec, execSync, execFileSync, spawn, spawnSync } from "child_process";',
  'import * as cp from "child_process";',
  'import cp2 = require("child_process");',
  'import { promisify as pfy } from "util";',
  'import shell from "shelljs";',
  'import vm from "node:vm";',
  'import { compileFunction, Script } from "vm";',
  "export async function handler(req: any, opts: any) {",
  '  const a = ["-c", req.body.cmd];',
  '  spawn("/bin/sh", a); // INJ argv in a variable',
  '  execFileSync("sh", a); // INJ',
  '  spawn("bash", ["-lc", req.body.cmd]); // INJ combined flags',
  '  spawn("bash", ["-ec", req.body.cmd]); // INJ',
  '  spawn("node", ["-e", req.body.code]); // INJ interpreter flag',
  '  spawn("cmd.exe", ["/c", req.body.cmd]); // INJ',
  '  spawn("ls", [req.body.x], { shell }); // INJ shorthand shell',
  '  spawnSync("ls", [req.body.x], opts); // INJ options not visible',
  '  spawn("ls", [req.body.x], { "shell": true }); // INJ quoted key',
  '  spawn("ls", [req.body.x], { ...opts }); // INJ spread options',
  "  const e = exec;",
  "  e(req.body.cmd); // INJ alias",
  "  const { execSync: go } = cp;",
  "  go(req.body.cmd); // INJ destructured from a namespace",
  "  const run2 = cp.execSync;",
  "  run2(req.body.cmd); // INJ",
  "  cp2.exec(req.body.cmd); // INJ import = require",
  "  const r = pfy(exec);",
  "  r(req.body.cmd); // INJ promisify under another name",
  '  cp["exec"](req.body.cmd); // INJ bracket access',
  "  (0, cp.exec)(req.body.cmd); // INJ indirect call",
  "  (0, eval)(req.body.code); // INJ indirect eval",
  "  globalThis.eval(req.body.code); // INJ",
  "  eval?.(req.body.code); // INJ",
  '  const cp3 = await import("child_process");',
  "  cp3.exec(req.body.cmd); // INJ dynamic import",
  "  shell.exec(req.body.cmd); // INJ shelljs",
  "  new Function(req.body.code); // INJ",
  "  vm.runInNewContext(req.body.code); // INJ",
  "  new vm.Script(req.body.code); // INJ",
  "  spawnSync(req.body.cmd, opts); // INJ second argument may be options",
  '  require("child_process")["execSync"](req.body.cmd); // INJ',
  '  spawn("sh", ["-c"].concat(req.body.cmd)); // INJ argv not a plain literal',
  "  const ops = { run: cp.exec }; // INJ escapes as a value",
  "  compileFunction(req.body.code); // INJ",
  "  new Script(req.body.code); // INJ",
  '  execFile("python3", a); // INJ interpreter with a hidden argv',
  "  let child: ReturnType<typeof spawn>; // type position: clear",
  '  const mode = { kind: "spawn", exec: "x" }; // strings: clear',
  '  spawn("ls", ["-la"], { shell: true }); // literal command with a shell: clear',
  '  spawn("git", ["-c", "core.pager=cat", "log"]); // -c with a literal: clear',
  '  new Function("return 1"); // literal: clear',
  "}",
  "class Runner {",
  "  run = execSync; // INJ class field escapes as a value",
  "}",
];

/** Lines that must NOT be CRITICAL: the false-positive classes from the triage. */
const CLEAN = [
  'import { execSync, spawn } from "child_process";',
  "export class Worker {",
  "  async spawn(): Promise<void> {", // method definition
  "    return;",
  "  }",
  "  run(s: string, req: any) {",
  '    execSync("git status --short 2>&1");', // literal command
  '    spawn("forge", ["mcp", "--project", req.body.root]);', // argument array, no shell
  "    /x/.exec(s);", // RegExp.exec
  "    this.spawn();", // method call
  "    // exec(req.body.cmd) in a comment is not a call",
  "  }",
  "}",
];

let root: string;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "forge-scan-calibration-"));
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "inject.ts"), INJECTIONS.join("\n"));
  fs.writeFileSync(path.join(root, "src", "clean.ts"), CLEAN.join("\n"));
  fs.writeFileSync(path.join(root, "src", "review.ts"), REVIEW_SHAPES.join("\n"));
  fs.writeFileSync(
    path.join(root, "src", "sql.ts"),
    ['const q = "SELECT * FROM users WHERE id = " + id;', "interface Row { updatedAt?: string; }"].join("\n"),
  );
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function criticalLines(report: { violations: Array<{ file: string; line: number; severity: string }> }, file: string) {
  return report.violations
    .filter((v) => v.file === file && v.severity === "critical")
    .map((v) => v.line)
    .sort((a, b) => a - b);
}

describe("command-injection rule (red control ii)", () => {
  it("still flags every shell shape built from request input as CRITICAL", async () => {
    const report = await new SecurityAuditor().runAudit(root, { waivers: [] });
    const expected = INJECTIONS.flatMap((line, i) => (line.includes("req.") && !line.startsWith("    `") ? [i + 1] : []));
    // The multi-line call is reported on its opening line.
    expected.push(INJECTIONS.indexOf("  execSync(") + 1);
    expect(criticalLines(report, "inject.ts")).toEqual([...new Set(expected)].sort((a, b) => a - b));
    expect(expected.length).toBe(10);
  });

  it("flags the shapes the independent review found, and only those", async () => {
    const report = await new SecurityAuditor().runAudit(root, { waivers: [] });
    const expected = REVIEW_SHAPES.flatMap((line, i) => (line.includes("// INJ") ? [i + 1] : []));
    expect(expected.length).toBe(33);
    expect(criticalLines(report, "review.ts")).toEqual(expected);
  });

  it("does not flag literal commands, argument arrays, RegExp.exec, method names or comments", async () => {
    const report = await new SecurityAuditor().runAudit(root, { waivers: [] });
    expect(criticalLines(report, "clean.ts")).toEqual([]);
  });

  it("flags a real SQL concatenation and not a field named updatedAt", async () => {
    const report = await new SecurityAuditor().runAudit(root, { waivers: [] });
    const sql = report.violations.filter((v) => v.file === "sql.ts" && v.category === "SQL Injection");
    expect(sql.map((v) => v.line)).toEqual([1]);
  });
});

/** A call is read to its end. NEXUS: GoPMO 1.18.7.7.19. */
describe("a call of many lines", () => {
  const IMPORTS = 'import { exec, execFile, spawn } from "child_process";\n';
  const scan = async (code: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-scan-long-"));
    try {
      fs.mkdirSync(path.join(dir, "src"));
      fs.writeFileSync(path.join(dir, "src", "long.ts"), IMPORTS + code);
      return criticalLines(await new SecurityAuditor().runAudit(dir, { waivers: [] }), "long.ts");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  /** `count` harmless options, one a line, before `last`. */
  const call = (count: number, last: string) =>
    ['execFile("npm", ["ls", name], {', ...Array.from({ length: count }, (_, i) => `  option${i}: ${i},`), `  ${last}`, "}, done);"].join("\n");

  it.each([1, 8, 12, 60])("finds the shell option below %i others", async (count) => {
    expect(await scan(call(count, "shell: true,"))).toEqual([2]);
    expect(await scan(call(count, "shell: windows,"))).toEqual([2]);
    expect(await scan(call(count, "shell: false,"))).toEqual([]);
  });

  it.each([
    ["a comment with an apostrophe", "  // npm's own words, (and more\n"],
    ["a block comment with a bracket", "  /* the end ) of it\n   , isn't here */\n"],
    ["an address in quotes", '  registry: "https://example.com",\n'],
    ["a regular expression with a quote and two slashes", "  name: text.replace(/['\"(]|\\/\\//g, ''),\n"],
    ["a division", "  limit: size / 2, half: size / 4,\n"],
  ])("reads over %s", async (_name, line) => {
    const code = (shell: string) => `execFile("npm", ["ls", name], {\n${line}  shell: ${shell},\n}, done);`;
    expect(await scan(code("true"))).toEqual([2]);
    expect(await scan(code("false"))).toEqual([]);
  });

  it("says so when it finds no end", async () => {
    expect(await scan('execFile("npm", ["ls", name], {\n  cwd: root,\n')).toEqual([2]);
  });
});

describe("classifyProcessCall", () => {
  it("clears a literal exec and flags any other exec argument", () => {
    expect(classifyProcessCall("execSync", ['"npm --version"'])).toBeNull();
    expect(classifyProcessCall("exec", ["`git status`"])).toBeNull();
    expect(classifyProcessCall("exec", ["`ls ${dir}`"])?.severity).toBe("critical");
    expect(classifyProcessCall("exec", ["cmd"])?.severity).toBe("critical");
    expect(classifyProcessCall("exec", [])?.severity).toBe("critical");
  });

  it("clears an argument array, reports a non-literal executable as HIGH, and flags shell forms", () => {
    expect(classifyProcessCall("spawn", ['"git"', '["log", ref]'])).toBeNull();
    expect(classifyProcessCall("spawn", ["bin", "[]"])?.severity).toBe("high");
    expect(classifyProcessCall("spawn", ['"bash"', '["-c", script]'])?.severity).toBe("critical");
    expect(classifyProcessCall("spawn", ['"bash"', '["-c", "echo ok"]'])).toBeNull();
    expect(classifyProcessCall("execFile", ['"git"', "[x]", "{ shell: true }"])?.severity).toBe("critical");
    expect(classifyProcessCall("spawn", ['"git"', '["status"]', "{ shell: false }"])).toBeNull();
  });

  it("takes options from their place only, and trusts no place after a spread", () => {
    const [npm, list] = ['"npm"', '["ls", name]'];
    expect(classifyProcessCall("execFile", [npm, list, "{ cwd }", "done"])).toBeNull();
    for (const callback of ["(e, out) => done(out)", "(e: Error | null, out: string): void => done(out)", "out => done(out)", "async (e) => { done(e); }", "function (e) { done(e); }"]) {
      expect(classifyProcessCall("execFile", [npm, list, callback])).toBeNull();
    }
    expect(classifyProcessCall("execFile", [npm, list, "done"])?.severity).toBe("critical"); // may be options
    expect(classifyProcessCall("execFile", [npm, list, "(options)"])?.severity).toBe("critical");
    expect(classifyProcessCall("execFile", [npm, "...rest"])?.severity).toBe("critical");
    expect(classifyProcessCall("execFile", [npm, list, "...rest", "{ cwd }"])?.severity).toBe("critical");
  });

  it("parses arguments across quotes, templates and nesting", () => {
    expect(splitTopLevel('("a,b", `c${d(1, 2)}`, [e, f])', 0)).toEqual(['"a,b"', "`c${d(1, 2)}`", "[e, f]"]);
    expect(isLiteralString('"a\\"b"')).toBe(true);
    expect(isLiteralString("`a${b}`")).toBe(false);
    expect(isLiteralString('"a" + b')).toBe(false);
  });

  it("knows which local names launch a process", () => {
    const ctx = processCallContext(
      'import * as cp from "child_process";\nimport { exec as sh } from "node:child_process";\nconst run = promisify(execFile);',
    );
    expect(ctx.namespaces.has("cp")).toBe(true);
    expect(ctx.locals.get("sh")).toBe("exec");
    expect(ctx.locals.get("run")).toBe("execFile");
  });
});

describe("waivers are keyed to one symbol", () => {
  const two = [
    'import { exec } from "child_process";',
    "export class Runner {",
    "  runA(c: string) {",
    "    exec(c);",
    "  }",
    "  runB(c: string) {",
    "    exec(c);",
    "  }",
    "}",
  ];
  let dir: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-scan-waiver-"));
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src", "runner.ts"), two.join("\n"));
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const waiver = {
    file: "runner.ts",
    symbol: "Runner.runA",
    reason: "fixture: runs a shell command by contract",
    evidence: "fixture: nothing calls it from a request",
  };

  it("waives the finding inside its symbol and not the one in a sibling", async () => {
    const report = await new SecurityAuditor().runAudit(dir, { waivers: [waiver] });
    expect(report.suppressed.map((s) => s.line)).toEqual([4]);
    expect(report.suppressed[0].reason).toContain("No request path:");
    expect(criticalLines(report, "runner.ts")).toEqual([7]);
    expect(report.unusedWaivers).toEqual([]);
  });

  it("reports a waiver that covers nothing", async () => {
    const report = await new SecurityAuditor().runAudit(root, {
      waivers: [],
    });
    expect(report.unusedWaivers).toEqual([]);
    const stale = await new SecurityAuditor().runAudit(dir, {
      waivers: [waiver, { ...waiver, symbol: "Runner.runB" }, { ...waiver, file: "runner.ts", symbol: "Runner.runA" }],
    });
    expect(stale.unusedWaivers).toEqual(["runner.ts Runner.runA"]);
  });

  it("refuses a waiver without a reason or evidence, or with no such symbol", async () => {
    await expect(new SecurityAuditor().runAudit(dir, { waivers: [{ ...waiver, reason: "ok" }] })).rejects.toThrow(
      /reason and evidence/,
    );
    await expect(new SecurityAuditor().runAudit(dir, { waivers: [{ ...waiver, evidence: "" }] })).rejects.toThrow(
      /reason and evidence/,
    );
    await expect(
      new SecurityAuditor().runAudit(dir, { waivers: [{ ...waiver, symbol: "Runner.runC" }] }),
    ).rejects.toThrow(/no single definition/);
  });

  it("finds a symbol's body by brace matching", () => {
    expect(symbolLineRange(two, "runA")).toEqual([3, 5]);
    // Braces in strings, templates and comments do not count (review finding:
    // a "{" literal stretched a waiver into the next method).
    const tricky = [
      "class R {",
      "  runA() {",
      '    const m = "{";',
      "    const t = `${'{'}{`;",
      "    // }",
      "    /* { */",
      "    const re = /\\{/;",
      "  }",
      "  runB() {",
      "  }",
      "}",
    ];
    expect(symbolLineRange(tricky, "runA")).toEqual([2, 8]);
    expect(symbolLineRange(two, "runB")).toEqual([6, 8]);
    expect(symbolLineRange(two, "runC")).toBeNull();
  });
});
