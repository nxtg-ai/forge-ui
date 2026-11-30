// @vitest-environment node
/**
 * The raw-filesystem-write ban (GHSA-c6cm-5wpm-gx44 round 4).
 *
 * Every file under src/ that ships (tests and test tooling excluded) may use Node's fs modules
 * ("fs", "node:fs", "fs/promises", "node:fs/promises", "fs-extra") only to READ. Anything that
 * writes, creates, moves, links or deletes goes through src/services/contained-fs.ts, which refuses
 * symlinks, hard links and paths that leave the project.
 *
 * How the scan works:
 * - Each file is parsed with the TypeScript compiler, not matched with a regex. It follows every way
 *   a module can be bound: default, namespace and named imports (with aliases), `promises`,
 *   require(), import(), destructuring, `x.promises`, and `fs["name"]`.
 * - Deny by default: a member not on READ_MEMBERS is a write. That covers writeFile, mkdir, rename,
 *   copyFile, cp, appendFile, createWriteStream, symlink, link, truncate, rm, unlink, rmdir, chmod,
 *   utimes, their Sync forms, the fs-extra helpers, and anything Node adds later.
 * - open/openSync are reads only with no flags or a literal "r", "rs" or "sr" flag.
 * - A computed member (`fs[name]`) is always a write.
 *
 * The allowlist names a file, the exact count of each write member it uses, and why. A file's
 * counts must match exactly: one write more is red, and an entry that no longer matches is red, so
 * removing an entry or adding a write in an allowlisted file both fail.
 *
 * Not covered, by design:
 * - Tests, fixtures and test tooling (__tests__, *.test.*, *.spec.*, src/test/). src/test/reports/
 *   runs only against this repository, from npm scripts.
 * - Writes made by child processes. git, npm, the claude CLI and agent workers run with a working
 *   folder inside the project and write what those tools write. This gate covers forge-ui's own
 *   file calls; it does not and cannot sandbox another program.
 * - An fs module object passed into a function as a parameter, or reached through a library that
 *   wraps fs. Neither exists in src/ today.
 *
 * NEXUS: DIRECTIVE-NXTG-20261130-03 round 4 (forge-pm seat 3, NEXUS 20278f7), PRM-NXTG-20261130-13.
 */
import { describe, it, expect, vi } from "vitest";
import * as path from "node:path";
import ts from "typescript";

vi.unmock("fs");
vi.unmock("node:fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

const REPO_ROOT = path.resolve(__dirname, "../../..");
const SRC = path.join(REPO_ROOT, "src");

const FS_MODULES = new Set(["fs", "node:fs", "fs/promises", "node:fs/promises", "fs-extra"]);

/** Members that only read. Everything else an fs module exports is treated as a write. */
const READ_MEMBERS = new Set([
  "access",
  "accessSync",
  "close",
  "closeSync",
  "constants",
  "createReadStream",
  "Dirent",
  "exists",
  "existsSync",
  "fstat",
  "fstatSync",
  "lstat",
  "lstatSync",
  "opendir",
  "opendirSync",
  "read",
  "readdir",
  "readdirSync",
  "readFile",
  "readFileSync",
  "readlink",
  "readlinkSync",
  "readSync",
  "realpath",
  "realpathSync",
  "stat",
  "Stats",
  "statSync",
  "unwatchFile",
  "watch",
  "watchFile",
  "F_OK",
  "R_OK",
  "W_OK",
  "X_OK",
]);
const OPEN_MEMBERS = new Set(["open", "openSync"]);
const READ_FLAGS = new Set(["r", "rs", "sr"]);

export interface Violation {
  member: string;
  line: number;
}

function moduleOf(expr: ts.Expression | undefined): string | null {
  if (!expr) return null;
  let e: ts.Expression = expr;
  while (ts.isAwaitExpression(e) || ts.isParenthesizedExpression(e)) e = e.expression;
  if (ts.isCallExpression(e) && e.arguments.length === 1 && ts.isStringLiteralLike(e.arguments[0])) {
    const isRequire = ts.isIdentifier(e.expression) && e.expression.text === "require";
    const isImport = e.expression.kind === ts.SyntaxKind.ImportKeyword;
    if ((isRequire || isImport) && FS_MODULES.has(e.arguments[0].text)) return e.arguments[0].text;
  }
  return null;
}

/** Scan one source text. Exported shape is what the evasion fixtures below exercise. */
export function scanSource(fileName: string, text: string): Violation[] {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const namespaces = new Set<string>();
  const named = new Map<string, string>(); // local name -> fs member
  const bindingNodes = new Set<ts.Node>();
  const violations: Violation[] = [];
  const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

  const isNamespaceExpr = (e: ts.Expression): boolean => {
    let x: ts.Expression = e;
    while (ts.isAwaitExpression(x) || ts.isParenthesizedExpression(x)) x = x.expression;
    if (moduleOf(x)) return true;
    if (ts.isIdentifier(x)) return namespaces.has(x.text);
    if (ts.isPropertyAccessExpression(x) && x.name.text === "promises") return isNamespaceExpr(x.expression);
    if (ts.isPropertyAccessExpression(x) && x.name.text === "default") return isNamespaceExpr(x.expression);
    return false;
  };

  const bindName = (name: ts.BindingName, member: string | null) => {
    if (ts.isIdentifier(name)) {
      bindingNodes.add(name);
      if (member === null || member === "promises" || member === "default") namespaces.add(name.text);
      else named.set(name.text, member);
      return;
    }
    if (ts.isObjectBindingPattern(name)) {
      for (const el of name.elements) {
        const key = el.propertyName && (ts.isIdentifier(el.propertyName) || ts.isStringLiteralLike(el.propertyName)) ? el.propertyName.text : ts.isIdentifier(el.name) ? el.name.text : null;
        if (key === null) continue;
        bindName(el.name, key);
      }
    }
  };

  // Pass 1: bindings, in source order (aliases of aliases resolve because declarations precede use).
  const collect = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && FS_MODULES.has(node.moduleSpecifier.text)) {
      const clause = node.importClause;
      if (clause && !clause.isTypeOnly) {
        if (clause.name) {
          bindingNodes.add(clause.name);
          namespaces.add(clause.name.text);
        }
        const nb = clause.namedBindings;
        if (nb && ts.isNamespaceImport(nb)) {
          bindingNodes.add(nb.name);
          namespaces.add(nb.name.text);
        } else if (nb && ts.isNamedImports(nb)) {
          for (const el of nb.elements) {
            if (el.isTypeOnly) continue;
            const member = (el.propertyName ?? el.name).text;
            bindingNodes.add(el.name);
            if (member === "promises" || member === "default") namespaces.add(el.name.text);
            else named.set(el.name.text, member);
          }
        }
      }
    }
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const spec = node.moduleReference.expression;
      if (ts.isStringLiteral(spec) && FS_MODULES.has(spec.text)) {
        bindingNodes.add(node.name);
        namespaces.add(node.name.text);
      }
    }
    if (ts.isVariableDeclaration(node) && node.initializer && isNamespaceExpr(node.initializer)) {
      bindName(node.name, null);
    }
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer &&
      ts.isPropertyAccessExpression(node.initializer) &&
      isNamespaceExpr(node.initializer.expression) &&
      ts.isIdentifier(node.name)
    ) {
      // const w = fs.writeFile
      bindingNodes.add(node.name);
      named.set(node.name.text, node.initializer.name.text);
    }
    ts.forEachChild(node, collect);
  };
  collect(sf);

  const check = (member: string, node: ts.Node, call?: ts.CallExpression) => {
    if (member === "promises" || member === "default") return;
    if (READ_MEMBERS.has(member)) return;
    if (OPEN_MEMBERS.has(member) && call) {
      const flags = call.arguments[1];
      if (!flags || (ts.isStringLiteralLike(flags) && READ_FLAGS.has(flags.text))) return;
    }
    violations.push({ member, line: lineOf(node) });
  };
  const callOf = (node: ts.Node): ts.CallExpression | undefined =>
    node.parent && ts.isCallExpression(node.parent) && node.parent.expression === node ? node.parent : undefined;

  // Pass 2: uses.
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAccessExpression(node) && isNamespaceExpr(node.expression)) {
      check(node.name.text, node, callOf(node));
    } else if (ts.isElementAccessExpression(node) && isNamespaceExpr(node.expression)) {
      const arg = node.argumentExpression;
      if (ts.isStringLiteralLike(arg)) check(arg.text, node, callOf(node));
      else violations.push({ member: "[computed]", line: lineOf(node) });
    } else if (ts.isIdentifier(node) && named.has(node.text) && !bindingNodes.has(node)) {
      const parent = node.parent;
      const isPropertyName =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isMethodDeclaration(parent) && parent.name === node) ||
        (ts.isPropertyDeclaration(parent) && parent.name === node) ||
        (ts.isPropertySignature(parent) && parent.name === node) ||
        (ts.isMethodSignature(parent) && parent.name === node) ||
        ts.isImportSpecifier(parent) ||
        ts.isExportSpecifier(parent) ||
        ts.isBindingElement(parent);
      if (!isPropertyName) check(named.get(node.text)!, node, callOf(node));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
}

/** Files to scan: shipped TypeScript under src/. */
function shippedFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(REPO_ROOT, full).split(path.sep).join("/");
      if (entry.isDirectory()) {
        if (entry.name === "__tests__" || entry.name === "node_modules" || rel === "src/test") continue;
        walk(full);
      } else if (/\.(ts|tsx|mts|cts)$/.test(entry.name) && !/\.d\.ts$/.test(entry.name) && !/\.(test|spec)\.[mc]?tsx?$/.test(entry.name)) {
        out.push(rel);
      }
    }
  };
  walk(SRC);
  return out.sort();
}

/**
 * The only files allowed to write without contained-fs. Each writes outside any project: the
 * user's own ~/.forge folder or a fresh private temp folder.
 */
const ALLOWLIST: Record<string, { members: Record<string, number>; reason: string }> = {
  "src/services/contained-fs.ts": {
    members: { mkdir: 2, open: 2, rename: 1, rm: 1, unlink: 2 },
    reason: "the helper itself; each call runs only after its folder and file checks",
  },
  "src/server/auth/ui-auth.ts": {
    members: { mkdirSync: 1, writeFileSync: 1, fchmodSync: 1 },
    reason: "the dashboard login secret, in the user's config folder (or FORGE_UI_SECRET_FILE), never in a project",
  },
  "src/core/runspace-manager.ts": {
    members: { mkdir: 3, writeFile: 1 },
    reason: "~/.forge, ~/.forge/cache, ~/.forge/logs and ~/.forge/projects.json in the user's home folder; project files use contained-fs",
  },
  "src/orchestration/mcp-suggestion-engine.ts": {
    members: { mkdtemp: 1, rm: 1 },
    reason: "a fresh private folder from mkdtemp under os.tmpdir(), removed after the suggestion run",
  },
};

function countByMember(violations: Violation[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const v of violations) counts[v.member] = (counts[v.member] ?? 0) + 1;
  return counts;
}

describe("no raw filesystem writes under src/ (GHSA-c6cm-5wpm-gx44 round 4)", () => {
  const files = shippedFiles();
  const results = new Map(files.map((f) => [f, scanSource(f, fs.readFileSync(path.join(REPO_ROOT, f), "utf-8"))]));

  it("scans the shipped source tree", () => {
    expect(files.length).toBeGreaterThan(150);
    expect(files).toContain("src/server/api-server.ts");
    expect(files).toContain("src/services/contained-fs.ts");
    expect(files.some((f) => f.includes("__tests__") || f.startsWith("src/test/"))).toBe(false);
  });

  it("finds no write outside contained-fs and the named allowlist", () => {
    const unexpected: string[] = [];
    for (const [file, violations] of results) {
      if (violations.length === 0 || ALLOWLIST[file]) continue;
      for (const v of violations) unexpected.push(`${file}:${v.line} ${v.member}`);
    }
    expect(unexpected, "Write through src/services/contained-fs.ts instead").toEqual([]);
  });

  it.each(Object.keys(ALLOWLIST))("allowlist entry %s matches the file exactly", (file) => {
    expect(results.has(file), `${file} no longer exists; remove its allowlist entry`).toBe(true);
    expect(countByMember(results.get(file)!)).toEqual(ALLOWLIST[file].members);
    expect(ALLOWLIST[file].reason.length).toBeGreaterThan(10);
  });
});

describe("the scanner catches every way to reach a write", () => {
  const members = (src: string) => scanSource("fixture.ts", src).map((v) => v.member);

  it.each([
    ['import * as fs from "fs"; fs.writeFileSync("a", "b");', ["writeFileSync"]],
    ['import fs from "node:fs"; fs.mkdirSync("a");', ["mkdirSync"]],
    ['import * as fs from "fs/promises"; await fs.writeFile("a", "b");', ["writeFile"]],
    ['import { writeFile } from "fs/promises"; await writeFile("a", "b");', ["writeFile"]],
    ['import { writeFile as w } from "node:fs/promises"; await w("a", "b");', ["writeFile"]],
    ['import { promises as p } from "fs"; await p.rename("a", "b");', ["rename"]],
    ['import { promises } from "fs"; await promises.copyFile("a", "b");', ["copyFile"]],
    ['import * as fs from "fs"; await fs.promises.appendFile("a", "b");', ["appendFile"]],
    ['import * as fs from "fs"; const p = fs.promises; await p.symlink("a", "b");', ["symlink"]],
    ['const fs = require("fs"); fs.createWriteStream("a");', ["createWriteStream"]],
    ['require("fs").truncateSync("a");', ["truncateSync"]],
    ['const { cpSync } = require("node:fs"); cpSync("a", "b");', ["cpSync"]],
    ['const fs = await import("fs/promises"); await fs.mkdir("a");', ["mkdir"]],
    ['const { link } = await import("fs/promises"); await link("a", "b");', ["link"]],
    ['import * as fs from "fs"; const { writeFileSync: w } = fs; w("a", "b");', ["writeFileSync"]],
    ['import * as fs from "fs"; const w = fs.writeFile; w("a", "b", () => {});', ["writeFile", "writeFile"]],
    ['import * as fs from "fs"; fs["writeFileSync"]("a", "b");', ["writeFileSync"]],
    ['import * as fs from "fs"; const k = "writeFileSync"; fs[k]("a", "b");', ["[computed]"]],
    ['import * as fse from "fs-extra"; await fse.outputFile("a", "b");', ["outputFile"]],
    ['import fs = require("fs"); fs.unlinkSync("a");', ["unlinkSync"]],
    ['import * as fs from "fs/promises"; await fs.rm("a", { recursive: true });', ["rm"]],
    ['import * as fs from "fs/promises"; await fs.open("a", "w");', ["open"]],
    ['import * as fs from "fs"; fs.openSync("a", fs.constants.O_WRONLY);', ["openSync"]],
    ['import * as fs from "fs"; const fd = fs.openSync("a", "r");', []],
    ['import * as fs from "fs/promises"; await fs.readFile("a"); await fs.stat("a"); await fs.readdir("b");', []],
    ['import type { Stats } from "fs"; let s: Stats;', []],
    ['const adapter = { writeFile: async () => {} }; await adapter.writeFile();', []],
  ] as const)("%s", (src, expected) => {
    expect(members(src)).toEqual(expected);
  });
});
