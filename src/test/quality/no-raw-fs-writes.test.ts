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
 *   require() (also `(0, require)`, `module.require` and `process.mainModule.require`),
 *   createRequire(...)() under any alias, import(), destructuring, `x.promises`, `fs["name"]`, and
 *   casts such as `(fs as any)`, `<any>fs` and `fs!`.
 * - Loading a module by a name the scan cannot read (`import(name)`, `require(name)`) counts as a
 *   write, since that name may be "fs".
 * - An fs module object may only be used to reach a member or to declare a tracked alias. Passing
 *   it anywhere else (an argument, a spread, an assignment, a class field, a return, an export)
 *   counts as a write, since the scan cannot follow it. Re-exporting an fs module and
 *   `process.binding` (or `process["binding"]`, or any computed key on process) count too.
 * - A read member opened with a write flag (`readFileSync(p, { flag: "w" })`) counts as a write,
 *   and so does readFile, readFileSync or createReadStream with an options value the scan cannot
 *   read (a variable).
 * - Library file writers count too: winston's `transports.File` (however winston, its transports or
 *   File are imported or destructured) and `DailyRotateFile`.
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
 * - Libraries other than winston that write files internally. None is used in src/ today; add
 *   its constructor here when one is.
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
/** Read members whose options can carry an open flag; a non-literal options value may hide a write flag. */
const FLAGGED_READS = new Set(["readFile", "readFileSync", "createReadStream"]);
const MODULE_MODULES = new Set(["module", "node:module"]);
const OPEN_MEMBERS = new Set(["open", "openSync"]);
const READ_FLAGS = new Set(["r", "rs", "sr"]);

export interface Violation {
  member: string;
  line: number;
}

/** Strip wrappers that do not change the value: await, parentheses, `as`, `<T>`, `!`, `satisfies`. */
function unwrap(expr: ts.Expression): ts.Expression {
  let e = expr;
  while (
    ts.isAwaitExpression(e) ||
    ts.isParenthesizedExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isTypeAssertionExpression(e) ||
    ts.isNonNullExpression(e) ||
    ts.isSatisfiesExpression(e)
  ) {
    e = e.expression;
  }
  return e;
}

/** The outermost wrapper around node (see unwrap), so its parent is the real context. */
function outermost(node: ts.Expression): ts.Expression {
  let n: ts.Expression = node;
  while (
    n.parent &&
    (ts.isAwaitExpression(n.parent) ||
      ts.isParenthesizedExpression(n.parent) ||
      ts.isAsExpression(n.parent) ||
      ts.isTypeAssertionExpression(n.parent) ||
      ts.isNonNullExpression(n.parent) ||
      ts.isSatisfiesExpression(n.parent))
  ) {
    n = n.parent;
  }
  return n;
}

/** Scan one source text. Exported shape is what the evasion fixtures below exercise. */
export function scanSource(fileName: string, text: string): Violation[] {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const namespaces = new Set<string>();
  const named = new Map<string, string>(); // local name -> fs member
  const requires = new Set<string>(["require"]); // require and createRequire(...) results
  const createRequires = new Set<string>(["createRequire"]); // createRequire and its aliases
  const winstons = new Set<string>(); // the winston module object
  const transportsNames = new Set<string>(); // winston.transports
  const fileCtors = new Set<string>(); // winston.transports.File
  const bindingNodes = new Set<ts.Node>();
  const violations: Violation[] = [];
  const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

  const isCreateRequire = (callee: ts.Expression): boolean => {
    const c = unwrap(callee);
    return (ts.isIdentifier(c) && createRequires.has(c.text)) || (ts.isPropertyAccessExpression(c) && c.name.text === "createRequire");
  };

  /** A call that loads a module: require(...), a createRequire result, createRequire(x)(...), or import(...). */
  const isModuleLoad = (e: ts.CallExpression): boolean => {
    let callee = unwrap(e.expression);
    // (0, require)(...): the comma form calls its last operand.
    while (ts.isBinaryExpression(callee) && callee.operatorToken.kind === ts.SyntaxKind.CommaToken) callee = unwrap(callee.right);
    // module.require(...) and process.mainModule.require(...) load modules like require.
    const isModuleRequire =
      ts.isPropertyAccessExpression(callee) &&
      callee.name.text === "require" &&
      ((ts.isIdentifier(unwrap(callee.expression)) && (unwrap(callee.expression) as ts.Identifier).text === "module") ||
        (ts.isPropertyAccessExpression(unwrap(callee.expression)) && (unwrap(callee.expression) as ts.PropertyAccessExpression).name.text === "mainModule"));
    return (
      e.expression.kind === ts.SyntaxKind.ImportKeyword ||
      isModuleRequire ||
      (ts.isIdentifier(callee) && requires.has(callee.text)) ||
      (ts.isCallExpression(callee) && isCreateRequire(callee.expression))
    );
  };

  /** The module a load call names with a literal, e.g. "winston" for require("winston"). */
  const loadedModule = (expr: ts.Expression | undefined): string | null => {
    if (!expr) return null;
    const e = unwrap(expr);
    if (ts.isCallExpression(e) && e.arguments.length >= 1 && ts.isStringLiteralLike(e.arguments[0]) && isModuleLoad(e)) {
      return e.arguments[0].text;
    }
    return null;
  };

  const isWinstonExpr = (expr: ts.Expression): boolean => {
    const e = unwrap(expr);
    if (ts.isIdentifier(e)) return winstons.has(e.text);
    if (ts.isPropertyAccessExpression(e) && e.name.text === "default") return isWinstonExpr(e.expression);
    return loadedModule(e) === "winston";
  };

  /** winston's transports object: any `.transports`, or a name bound to it. */
  const isTransportsExpr = (expr: ts.Expression): boolean => {
    const e = unwrap(expr);
    if (ts.isIdentifier(e)) return transportsNames.has(e.text);
    return ts.isPropertyAccessExpression(e) && e.name.text === "transports";
  };

  /** require("fs"), createRequire(x)("fs"), a createRequire result called with "fs", or import("fs"). */
  const moduleOf = (expr: ts.Expression | undefined): string | null => {
    if (!expr) return null;
    const e = unwrap(expr);
    const name = loadedModule(e);
    return name !== null && FS_MODULES.has(name) ? name : null;
  };

  const isNamespaceExpr = (e: ts.Expression): boolean => {
    const x = unwrap(e);
    if (moduleOf(x)) return true;
    if (ts.isIdentifier(x)) return namespaces.has(x.text);
    if (ts.isPropertyAccessExpression(x) && (x.name.text === "promises" || x.name.text === "default")) return isNamespaceExpr(x.expression);
    return false;
  };

  /**
   * An fs module object may be used only to reach a member (fs.x, fs["x"]) or to declare a tracked
   * alias (const p = fs). Anywhere else (a call argument, a spread, an assignment, a class field,
   * a return, an export) it escapes the scan, so it counts as a write.
   */
  const escapes = (node: ts.Expression): boolean => {
    const top = outermost(node);
    const parent = top.parent;
    if (!parent) return false;
    if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === top) return false;
    if (ts.isVariableDeclaration(parent) && parent.initializer === top) return false;
    if (ts.isTypeQueryNode(parent) || ts.isQualifiedName(parent)) return false;
    return true;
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

  /** Names bound from `module` (createRequire), `winston`, winston.transports and its File. */
  const bindLibraryNames = (name: ts.BindingName, source: "module" | "winston" | "transports") => {
    if (ts.isIdentifier(name)) {
      if (source === "winston") winstons.add(name.text);
      if (source === "transports") transportsNames.add(name.text);
      return;
    }
    if (!ts.isObjectBindingPattern(name)) return;
    for (const el of name.elements) {
      const key = el.propertyName && (ts.isIdentifier(el.propertyName) || ts.isStringLiteralLike(el.propertyName)) ? el.propertyName.text : ts.isIdentifier(el.name) ? el.name.text : null;
      if (!ts.isIdentifier(el.name)) continue;
      if (source === "module" && key === "createRequire") createRequires.add(el.name.text);
      if (source === "winston" && key === "transports") transportsNames.add(el.name.text);
      if (source === "winston" && key === "default") winstons.add(el.name.text);
      if (source === "transports" && key === "File") fileCtors.add(el.name.text);
    }
  };

  // Pass 1: bindings, in source order (aliases of aliases resolve because declarations precede use).
  const collect = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && !node.importClause?.isTypeOnly) {
      const spec = node.moduleSpecifier.text;
      const clause = node.importClause;
      const nb = clause?.namedBindings;
      if (spec === "winston") {
        if (clause?.name) winstons.add(clause.name.text);
        if (nb && ts.isNamespaceImport(nb)) winstons.add(nb.name.text);
      }
      if ((spec === "winston" || MODULE_MODULES.has(spec)) && nb && ts.isNamedImports(nb)) {
        for (const el of nb.elements) {
          const member = (el.propertyName ?? el.name).text;
          if (spec === "winston" && member === "transports") transportsNames.add(el.name.text);
          if (MODULE_MODULES.has(spec) && member === "createRequire") createRequires.add(el.name.text);
        }
      }
    }
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const init = unwrap(node.initializer);
      const loaded = loadedModule(init);
      if (loaded !== null && MODULE_MODULES.has(loaded)) bindLibraryNames(node.name, "module");
      if (isWinstonExpr(init)) bindLibraryNames(node.name, "winston");
      if (isTransportsExpr(init)) bindLibraryNames(node.name, "transports");
      if (ts.isIdentifier(node.name) && ts.isIdentifier(init) && createRequires.has(init.text)) createRequires.add(node.name.text);
      if (ts.isIdentifier(node.name) && ts.isPropertyAccessExpression(init) && init.name.text === "File" && isTransportsExpr(init.expression)) {
        fileCtors.add(node.name.text);
      }
    }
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
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.name)) {
      const init = unwrap(node.initializer);
      if (ts.isCallExpression(init) && isCreateRequire(init.expression)) requires.add(node.name.text);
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
    if (OPEN_MEMBERS.has(member) && call) {
      const flags = call.arguments[1];
      if (!flags || (ts.isStringLiteralLike(flags) && READ_FLAGS.has(flags.text))) return;
    }
    if (READ_MEMBERS.has(member)) {
      // A read member opened with a write flag ({ flag: "w" }) writes. A spread may hide one.
      const options = call?.arguments[1] && unwrap(call.arguments[1]);
      if (options && FLAGGED_READS.has(member) && !ts.isObjectLiteralExpression(options) && !ts.isStringLiteralLike(options) && !ts.isFunctionLike(options) && options.kind !== ts.SyntaxKind.NullKeyword && !(ts.isIdentifier(options) && options.text === "undefined")) {
        // An options value the scan cannot read, such as a variable, may carry a write flag.
        violations.push({ member: `${member}{?}`, line: lineOf(node) });
        return;
      }
      if (options && ts.isObjectLiteralExpression(options)) {
        for (const prop of options.properties) {
          if (ts.isSpreadAssignment(prop)) {
            violations.push({ member: `${member}{...}`, line: lineOf(node) });
            return;
          }
          const key = prop.name && (ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name)) ? prop.name.text : null;
          if (key !== "flag" && key !== "flags") continue;
          const value = ts.isPropertyAssignment(prop) ? prop.initializer : undefined;
          if (!value || !ts.isStringLiteralLike(value) || !READ_FLAGS.has(value.text)) {
            violations.push({ member: `${member}{flag}`, line: lineOf(node) });
          }
        }
      }
      return;
    }
    violations.push({ member, line: lineOf(node) });
  };
  const isProcess = (expr: ts.Expression): boolean => {
    const e = unwrap(expr);
    return (ts.isIdentifier(e) && e.text === "process") || (ts.isPropertyAccessExpression(e) && e.name.text === "process");
  };
  const callOf = (node: ts.Node): ts.CallExpression | undefined =>
    node.parent && ts.isCallExpression(node.parent) && node.parent.expression === node ? node.parent : undefined;

  // Pass 2: uses.
  const visit = (node: ts.Node) => {
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && FS_MODULES.has(node.moduleSpecifier.text)) {
      violations.push({ member: "[re-export]", line: lineOf(node) });
    }
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && isProcess(node.expression)) {
      // process.binding / process["binding"]; a computed key on process may name it too.
      const key = ts.isPropertyAccessExpression(node)
        ? node.name.text
        : ts.isStringLiteralLike(node.argumentExpression)
          ? node.argumentExpression.text
          : null;
      if (key === null) violations.push({ member: "[process[computed]]", line: lineOf(node) });
      else if (key === "binding" || key === "_linkedBinding") violations.push({ member: "[process.binding]", line: lineOf(node) });
    }
    if (ts.isCallExpression(node) && isModuleLoad(node) && !(node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]))) {
      // import(name) or require(name) with a name the scan cannot read may load fs.
      violations.push({ member: "[dynamic-module]", line: lineOf(node) });
    }
    if (ts.isNewExpression(node)) {
      // Library file writers: winston's File transport and winston-daily-rotate-file.
      const ctor = unwrap(node.expression);
      const isWinstonFile =
        (ts.isPropertyAccessExpression(ctor) && ctor.name.text === "File" && isTransportsExpr(ctor.expression)) ||
        (ts.isIdentifier(ctor) && fileCtors.has(ctor.text));
      const isRotate = ts.isIdentifier(ctor) && /DailyRotateFile/.test(ctor.text);
      if (isWinstonFile) violations.push({ member: "transports.File", line: lineOf(node) });
      if (isRotate) violations.push({ member: "DailyRotateFile", line: lineOf(node) });
    }
    // An fs module object that escapes into a value position.
    if (ts.isIdentifier(node) && namespaces.has(node.text) && !bindingNodes.has(node)) {
      const parent = node.parent;
      const isName =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        ((ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent) || ts.isPropertySignature(parent) || ts.isMethodSignature(parent)) &&
          parent.name === node) ||
        ts.isImportSpecifier(parent) ||
        ts.isImportClause(parent) ||
        ts.isNamespaceImport(parent) ||
        ts.isBindingElement(parent);
      if (!isName && escapes(node)) violations.push({ member: "[alias]", line: lineOf(node) });
    }
    if (ts.isPropertyAccessExpression(node) && (node.name.text === "promises" || node.name.text === "default") && isNamespaceExpr(node) && escapes(node)) {
      violations.push({ member: "[alias]", line: lineOf(node) });
    }
    if (ts.isCallExpression(node) && moduleOf(node) && escapes(node)) {
      violations.push({ member: "[alias]", line: lineOf(node) });
    }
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
    members: { mkdir: 2, open: 6, rename: 2, rm: 1, rmdir: 1, unlink: 3 },
    reason: "the helper itself; each call runs only after its folder and file checks (four of the opens are for reading: three folders and readCapped)",
  },
  "src/monitoring/read-capped-sync.ts": {
    members: { openSync: 1 },
    reason: "opens for reading only (O_RDONLY); it has no write call",
  },
  "src/server/auth/ui-auth.ts": {
    members: { mkdirSync: 1, writeFileSync: 1, fchmodSync: 1 },
    reason: "the dashboard login secret, in the user's config folder (or FORGE_UI_SECRET_FILE), never in a project",
  },
  "src/core/runspace-manager.ts": {
    members: { mkdir: 3, writeFile: 1 },
    reason: "~/.forge, ~/.forge/cache, ~/.forge/logs and ~/.forge/projects.json in the user's home folder; project files use contained-fs",
  },
  "src/utils/logger.ts": {
    members: { "transports.File": 2 },
    reason: "production log files in FORGE_LOG_DIR or ~/.forge/logs, never the working folder (logDirectory())",
  },
  "src/services/npm-outdated.ts": {
    members: { mkdtemp: 1, writeFile: 1, rm: 1 },
    reason: "a fresh private folder from mkdtemp under os.tmpdir() for npm outdated, removed after it",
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
    // Seat-4 gaps (GHSA-mf79-4w78-hr8j): each must be caught.
    ['import { createRequire } from "module"; const req = createRequire(import.meta.url); req("fs").writeFileSync("a", "b");', ["writeFileSync"]],
    ['import { createRequire } from "node:module"; createRequire(import.meta.url)("fs").mkdirSync("a");', ["mkdirSync"]],
    ['import { createRequire } from "module"; const r = createRequire(import.meta.url); const fs = r("node:fs"); fs.renameSync("a", "b");', ["renameSync"]],
    ['export * from "fs";', ["[re-export]"]],
    ['export { writeFile } from "fs/promises";', ["[re-export]"]],
    ['const b = process.binding("fs"); b.writeString(1, "x");', ["[process.binding]"]],
    ['import * as fs from "fs"; (fs as any).writeFileSync("a", "b");', ["writeFileSync"]],
    ['import * as fs from "fs"; (<any>fs).appendFileSync("a", "b");', ["appendFileSync"]],
    ['import * as fs from "fs"; fs!.truncateSync("a");', ["truncateSync"]],
    ['import * as fs from "fs"; fs.readFileSync("a", { flag: "w" });', ["readFileSync{flag}"]],
    ['import * as fs from "fs/promises"; await fs.readFile("a", { encoding: "utf-8", flag: "a+" });', ["readFile{flag}"]],
    ['import * as fs from "fs"; fs.createReadStream("a", { flags: "w" });', ["createReadStream{flag}"]],
    ['import * as fs from "fs"; const o = { flag: "w" }; fs.readFileSync("a", { ...o });', ["readFileSync{...}"]],
    ['import * as fs from "fs"; const x = { ...fs };', ["[alias]"]],
    ['import * as fs from "fs"; let x: unknown; x = fs;', ["[alias]"]],
    ['import * as fs from "fs"; class A { f = fs; }', ["[alias]"]],
    ['import * as fs from "fs"; function g(m: unknown) { return m; } g(fs);', ["[alias]"]],
    ['import * as fs from "fs"; export { fs };', ["[alias]"]],
    ['import * as fs from "fs"; const o = { fs };', ["[alias]"]],
    ['import * as fs from "fs"; function g(m: unknown) { return m; } g(fs.promises);', ["[alias]"]],
    ['function g(m: unknown) { return m; } g(require("fs"));', ["[alias]"]],
    ['import winston from "winston"; new winston.transports.File({ filename: "x.log" });', ["transports.File"]],
    ['import DailyRotateFile from "winston-daily-rotate-file"; new DailyRotateFile({ filename: "x" });', ["DailyRotateFile"]],
    // Write-gate review of v3.5.11: seven more shapes, each must be caught.
    ['const m = "fs"; const f = await import(m); f.writeFileSync("a", "b");', ["[dynamic-module]"]],
    ['import { createRequire as cr } from "node:module"; const r = cr(import.meta.url); r("fs").writeFileSync("a", "b");', ["writeFileSync"]],
    ['import * as fs from "fs"; const o = { flag: "w" } as const; fs.readFileSync("victim", o);', ["readFileSync{?}"]],
    ['import { transports } from "winston"; new transports.File({ filename: "logs/x.log" });', ["transports.File"]],
    ['import winston from "winston"; const { File } = winston.transports; new File({ filename: "logs/x.log" });', ["transports.File"]],
    ['const b = (process as any)["binding"]("fs"); b.writeString(1, "x");', ["[process.binding]"]],
    ['import { createRequire } from "module"; const r = createRequire(import.meta.url); const n = "fs"; r(n).writeFileSync("a", "b");', ["[dynamic-module]"]],
    // Neighbours of those shapes.
    ['import { transports as t } from "winston"; const F = t.File; new F({ filename: "x" });', ["transports.File"]],
    ['const w = require("winston"); const { transports: tr } = w; new tr.File({ filename: "x" });', ["transports.File"]],
    ['const { createRequire: mk } = require("node:module"); mk(import.meta.url)("fs").rmSync("a");', ["rmSync"]],
    ['import { createRequire } from "module"; const cr = createRequire; cr(import.meta.url)("fs").unlinkSync("a");', ["unlinkSync"]],
    ['const k = "binding"; (process as any)[k]("fs");', ["[process[computed]]"]],
    ['globalThis.process.binding("fs");', ["[process.binding]"]],
    ['const n = "fs"; require(n).writeFileSync("a", "b");', ["[dynamic-module]"]],
    ['import * as fs from "fs"; const opts = { flags: "w" }; fs.createReadStream("a", opts);', ["createReadStream{?}"]],
    ['globalThis.process.mainModule!.require("fs").writeFileSync("a", "b");', ["writeFileSync"]],
    ['(0, require)("fs").writeFileSync("a", "b");', ["writeFileSync"]],
    ['module.require("fs").writeFileSync("a", "b");', ["writeFileSync"]],
    // Legitimate reads stay clean.
    ['import * as fs from "fs"; fs.readFileSync("a", "utf-8"); fs.readFileSync("a", { encoding: "utf-8", flag: "r" });', []],
    ['import * as fs from "fs"; const { constants } = fs; const p = fs.promises; await p.readFile("a");', []],
    ['import * as fs from "fs"; type T = typeof fs; let t: typeof fs.promises;', []],
    ['import * as fs from "fs"; fs.readFile("a", (e, d) => {}); fs.readFileSync("a", undefined); const s = fs.statSync("a", opts);', []],
    ['import winston from "winston"; new winston.transports.Console(); const f = new File(["x"], "a.txt");', []],
    ['const env = process["env"]; const p = process.platform;', []],
  ] as const)("%s", (src, expected) => {
    expect(members(src)).toEqual(expected);
  });
});
