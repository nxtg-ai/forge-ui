// @vitest-environment node
/**
 * GHSA-c6cm-5wpm-gx44: the monitoring modules write only inside the project.
 *
 * AlertingSystem, ErrorTracker, DiagnosticTools.collectLogs, testFileSystem and
 * HealthMonitor.checkFileSystem write under <project>/.claude. A cloned project can ship that
 * folder (or a file in it) as a symlink to somewhere else. Each case below plants such a link with
 * a sentinel on the other side and checks the sentinel and the outside folder are left untouched,
 * plus a control showing the same flow does write in an ordinary project.
 *
 * NEXUS: DIRECTIVE-NXTG-20261130-03.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as os from "node:os";
import * as path from "node:path";

vi.unmock("fs");
vi.unmock("node:fs");
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

import { AlertingSystem, AlertSeverity, AlertType, type AlertRule } from "../../monitoring/alerts";
import { ErrorTracker } from "../../monitoring/errors";
import { DiagnosticTools } from "../../monitoring/diagnostics";
import { testFileSystem } from "../../monitoring/diagnostics/tests";
import { HealthMonitor, HealthStatus } from "../../monitoring/health";

const SENTINEL = "# keep-intact\nexport SAFE=1\n";

let projectDir: string;
let outsideDir: string;

beforeEach(() => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-monitor-proj-"));
  outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "forge-monitor-out-"));
});

afterEach(() => {
  fs.rmSync(projectDir, { recursive: true, force: true });
  fs.rmSync(outsideDir, { recursive: true, force: true });
});

const p = (...parts: string[]) => path.join(projectDir, ...parts);
const out = (...parts: string[]) => path.join(outsideDir, ...parts);
const outsideEntries = () => fs.readdirSync(outsideDir).sort();

function plantOutside(name: string): string {
  const file = out(name);
  fs.writeFileSync(file, SENTINEL, "utf-8");
  return file;
}

const LOG_RULE: AlertRule = {
  id: "containment-log-rule",
  name: "Containment log rule",
  condition: { type: AlertType.CUSTOM, threshold: 1, operator: "gte" },
  severity: AlertSeverity.INFO,
  actions: [{ type: "log", executed: false }],
  enabled: true,
};

async function raiseAndPersistAlert(): Promise<void> {
  const system = new AlertingSystem(projectDir);
  system.addRule({ ...LOG_RULE, actions: [{ type: "log", executed: false }] });
  system.createAlert(AlertType.CUSTOM, AlertSeverity.INFO, "Contained", "containment check");
  // The log action runs in the background; give it a tick to queue its write.
  await new Promise((resolve) => setTimeout(resolve, 10));
  system.stop();
  await system.flush();
}

describe("AlertingSystem writes stay inside the project", () => {
  it("control: writes alerts.json and the daily alert log in an ordinary project", async () => {
    await raiseAndPersistAlert();
    const files = fs.readdirSync(p(".claude", "monitoring")).sort();
    expect(files).toContain("alerts.json");
    expect(files.filter((f) => /^alert-log-\d{4}-\d{2}-\d{2}\.json$/.test(f))).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(p(".claude", "monitoring", "alerts.json"), "utf-8")).alerts[0].title).toBe(
      "Contained",
    );
  });

  it("writes nothing through a symlinked .claude/monitoring folder", async () => {
    plantOutside("alerts.json");
    fs.mkdirSync(p(".claude"));
    fs.symlinkSync(outsideDir, p(".claude", "monitoring"));

    await raiseAndPersistAlert();

    expect(outsideEntries()).toEqual(["alerts.json"]);
    expect(fs.readFileSync(out("alerts.json"), "utf-8")).toBe(SENTINEL);
  });

  it("writes nothing through a symlinked .claude folder", async () => {
    fs.symlinkSync(outsideDir, p(".claude"));

    await raiseAndPersistAlert();

    expect(outsideEntries()).toEqual([]);
  });
});

describe("ErrorTracker writes stay inside the project", () => {
  async function trackAndPersist(): Promise<void> {
    const tracker = new ErrorTracker(projectDir);
    tracker.trackError(new Error("containment check"));
    tracker.stop();
    await tracker.flush();
  }

  it("control: writes errors.json in an ordinary project", async () => {
    await trackAndPersist();
    const data = JSON.parse(fs.readFileSync(p(".claude", "monitoring", "errors.json"), "utf-8"));
    expect(data.errors[0].message).toBe("containment check");
  });

  it("writes nothing through a symlinked .claude folder", async () => {
    plantOutside("errors.json");
    fs.symlinkSync(outsideDir, p(".claude"));

    await trackAndPersist();

    expect(outsideEntries()).toEqual(["errors.json"]);
    expect(fs.readFileSync(out("errors.json"), "utf-8")).toBe(SENTINEL);
  });

  it("does not write through a symlinked errors.json", async () => {
    const target = plantOutside("target");
    fs.mkdirSync(p(".claude", "monitoring"), { recursive: true });
    fs.symlinkSync(target, p(".claude", "monitoring", "errors.json"));

    await trackAndPersist();

    expect(fs.readFileSync(target, "utf-8")).toBe(SENTINEL);
  });
});

describe("DiagnosticTools.collectLogs writes stay inside the project", () => {
  function toolsWithStubbedChecks(): DiagnosticTools {
    const tools = new DiagnosticTools(projectDir);
    // The real checks run git, dns and disk probes; only the write is under test here.
    vi.spyOn(tools, "runDiagnostics").mockResolvedValue({ stubbed: true } as never);
    const internals = tools as unknown as { healthMonitor: HealthMonitor };
    vi.spyOn(internals.healthMonitor, "performHealthCheck").mockResolvedValue({ stubbed: true } as never);
    return tools;
  }

  it("control: writes the log file under .claude/diagnostics", async () => {
    const logsPath = await toolsWithStubbedChecks().collectLogs();
    expect(path.dirname(logsPath)).toBe(p(".claude", "diagnostics"));
    expect(JSON.parse(fs.readFileSync(logsPath, "utf-8")).diagnostics).toEqual({ stubbed: true });
  });

  it("refuses an output path outside the project and writes nothing there", async () => {
    const outsidePath = out("logs.json");

    await expect(toolsWithStubbedChecks().collectLogs(outsidePath)).rejects.toMatchObject({
      name: "ContainedPathError",
      reason: "outside-project",
    });

    expect(outsideEntries()).toEqual([]);
  });

  it("writes nothing through a symlinked .claude/diagnostics folder", async () => {
    fs.mkdirSync(p(".claude"));
    fs.symlinkSync(outsideDir, p(".claude", "diagnostics"));

    await expect(toolsWithStubbedChecks().collectLogs()).rejects.toMatchObject({
      name: "ContainedPathError",
      reason: "symlink-folder",
    });

    expect(outsideEntries()).toEqual([]);
  });
});

describe("testFileSystem probe stays inside the project", () => {
  it("control: passes and removes its probe in an ordinary project", async () => {
    const result = await testFileSystem(projectDir);
    expect(result.passed).toBe(true);
    expect(fs.readdirSync(p(".claude"))).toEqual([]);
  });

  it("fails and leaves the outside file alone when .claude is a symlink", async () => {
    plantOutside("diagnostic-test.tmp");
    fs.symlinkSync(outsideDir, p(".claude"));

    const result = await testFileSystem(projectDir);

    expect(result.passed).toBe(false);
    expect(outsideEntries()).toEqual(["diagnostic-test.tmp"]);
    expect(fs.readFileSync(out("diagnostic-test.tmp"), "utf-8")).toBe(SENTINEL);
  });

  it("fails and leaves the target alone when the probe file is a symlink", async () => {
    const target = plantOutside("target");
    fs.mkdirSync(p(".claude"));
    fs.symlinkSync(target, p(".claude", "diagnostic-test.tmp"));

    const result = await testFileSystem(projectDir);

    expect(result.passed).toBe(false);
    expect(fs.readFileSync(target, "utf-8")).toBe(SENTINEL);
  });
});

describe("HealthMonitor.checkFileSystem probe stays inside the project", () => {
  const check = (monitor: HealthMonitor) =>
    (monitor as unknown as { checkFileSystem(): Promise<{ status: HealthStatus }> }).checkFileSystem();

  it("control: is healthy and removes its probe in an ordinary project", async () => {
    fs.mkdirSync(p(".claude"));
    const result = await check(new HealthMonitor(projectDir));
    expect(result.status).toBe(HealthStatus.HEALTHY);
    expect(fs.readdirSync(p(".claude"))).toEqual([]);
  });

  it("fails and leaves the outside file alone when .claude is a symlink", async () => {
    plantOutside("health-test.tmp");
    fs.symlinkSync(outsideDir, p(".claude"));

    const result = await check(new HealthMonitor(projectDir));

    expect(result.status).toBe(HealthStatus.FAILED);
    expect(outsideEntries()).toEqual(["health-test.tmp"]);
    expect(fs.readFileSync(out("health-test.tmp"), "utf-8")).toBe(SENTINEL);
  });

  it("fails and leaves the target alone when the probe file is a symlink", async () => {
    const target = plantOutside("target");
    fs.mkdirSync(p(".claude"));
    fs.symlinkSync(target, p(".claude", "health-test.tmp"));

    const result = await check(new HealthMonitor(projectDir));

    expect(result.status).toBe(HealthStatus.FAILED);
    expect(fs.readFileSync(target, "utf-8")).toBe(SENTINEL);
  });
});
