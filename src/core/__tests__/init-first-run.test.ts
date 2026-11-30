/**
 * Tests for First-Run Initialization
 * @vitest-environment node
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type * as fsTypes from "fs";
import {
  ContainedPathError,
  ensureDirInside,
  readInside,
  writeInside,
} from "../../services/contained-fs";

// Writes go through contained-fs (GHSA-c6cm-5wpm-gx44), which is tested against real folders on
// its own; src/test/security/maintenance-write-containment.test.ts covers this module end to end.
// relInside and ContainedPathError stay real, so the outside-the-project check still runs.
vi.mock("../../services/contained-fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/contained-fs")>();
  return {
    ...actual,
    ensureDirInside: vi.fn(),
    readInside: vi.fn(),
    writeInside: vi.fn(),
  };
});

// Mock the logger module
vi.mock("../../utils/logger", () => ({
  getLogger: vi.fn(() => ({
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
  })),
}));

describe("init-first-run", () => {
  // Import after mocks are set up
  let fs: typeof fsTypes.promises;
  let path: typeof import("path");
  let ensureExists: any;
  let ensureDir: any;
  let copyIfNotExists: any;
  let initializeUserEnvironment: any;
  let isInitialized: any;
  let getInitializationInfo: any;

  const CLAUDE_DIR = ".claude";
  /** A project-relative path the way contained-fs receives it. */
  const rel = (p: string) => p.split(path.sep).join("/");
  const MARKER_REL = ".claude/FORGE-ENABLED";
  const mockEnsureDir = vi.mocked(ensureDirInside);
  const mockRead = vi.mocked(readInside);
  const mockWrite = vi.mocked(writeInside);
  /** writeInside calls that copied a template (mode "create"). */
  const copyCalls = () => mockWrite.mock.calls.filter((call) => call[3].mode === "create");

  beforeEach(async () => {
    vi.clearAllMocks();
    mockEnsureDir.mockResolvedValue("/project/dir");
    mockRead.mockResolvedValue("template content");
    mockWrite.mockResolvedValue(undefined);

    // Import modules
    const pathModule = await import("path");
    path = pathModule;

    const fsModule = await import("fs");
    fs = fsModule.promises;

    const initModule = await import("../init-first-run");
    ensureExists = initModule.ensureExists;
    ensureDir = initModule.ensureDir;
    copyIfNotExists = initModule.copyIfNotExists;
    initializeUserEnvironment = initModule.initializeUserEnvironment;
    isInitialized = initModule.isInitialized;
    getInitializationInfo = initModule.getInitializationInfo;
  });

  describe("ensureExists", () => {
    it("should return true if file exists", async () => {
      const mockAccess = vi.mocked(fs.access);
      mockAccess.mockResolvedValueOnce(undefined);

      const result = await ensureExists("/some/path");

      expect(result).toBe(true);
      expect(mockAccess).toHaveBeenCalledWith("/some/path");
    });

    it("should return false if file does not exist", async () => {
      const mockAccess = vi.mocked(fs.access);
      mockAccess.mockRejectedValueOnce(new Error("ENOENT"));

      const result = await ensureExists("/nonexistent/path");

      expect(result).toBe(false);
      expect(mockAccess).toHaveBeenCalledWith("/nonexistent/path");
    });

    it("should handle permission errors gracefully", async () => {
      const mockAccess = vi.mocked(fs.access);
      mockAccess.mockRejectedValueOnce(new Error("EACCES"));

      const result = await ensureExists("/forbidden/path");

      expect(result).toBe(false);
    });
  });

  describe("ensureDir", () => {
    it("should create the directory inside the project, one level at a time", async () => {
      await ensureDir("new/directory");

      expect(mockEnsureDir).toHaveBeenCalledWith(process.cwd(), "new/directory");
    });

    it("should handle existing directory gracefully", async () => {
      mockEnsureDir.mockRejectedValueOnce(
        Object.assign(new Error("EEXIST"), { code: "EEXIST" }),
      );

      await expect(ensureDir("existing/directory")).resolves.not.toThrow();
      expect(mockEnsureDir).toHaveBeenCalledWith(process.cwd(), "existing/directory");
    });

    it("should handle permission errors gracefully", async () => {
      mockEnsureDir.mockRejectedValueOnce(new Error("EACCES"));

      await expect(ensureDir("forbidden/directory")).resolves.not.toThrow();
    });

    it("should refuse a directory outside the project without creating it", async () => {
      await expect(ensureDir("/outside/directory")).resolves.not.toThrow();
      expect(mockEnsureDir).not.toHaveBeenCalled();
    });
  });

  describe("copyIfNotExists", () => {
    it("should copy file if destination does not exist", async () => {
      const mockAccess = vi.mocked(fs.access);

      mockAccess.mockRejectedValueOnce(new Error("ENOENT"));

      const result = await copyIfNotExists("src/file.txt", "dest/file.txt");

      expect(result).toBe(true);
      expect(mockAccess).toHaveBeenCalledWith("dest/file.txt");
      expect(mockRead).toHaveBeenCalledWith(process.cwd(), "src/file.txt", {
        maxBytes: expect.any(Number),
      });
      expect(mockWrite).toHaveBeenCalledWith(
        process.cwd(),
        "dest/file.txt",
        "template content",
        { mode: "create", maxBytes: expect.any(Number) },
      );
    });

    it("should not copy file if destination exists", async () => {
      const mockAccess = vi.mocked(fs.access);

      mockAccess.mockResolvedValueOnce(undefined);

      const result = await copyIfNotExists("src/file.txt", "dest/file.txt");

      expect(result).toBe(false);
      expect(mockAccess).toHaveBeenCalledWith("dest/file.txt");
      expect(mockWrite).not.toHaveBeenCalled();
    });

    it("should propagate copy errors", async () => {
      const mockAccess = vi.mocked(fs.access);

      mockAccess.mockRejectedValueOnce(new Error("ENOENT"));
      mockWrite.mockRejectedValueOnce(new Error("Copy failed"));

      await expect(
        copyIfNotExists("src/file.txt", "dest/file.txt"),
      ).rejects.toThrow("Copy failed");
    });

    it("should refuse a destination outside the project", async () => {
      const mockAccess = vi.mocked(fs.access);

      mockAccess.mockRejectedValueOnce(new Error("ENOENT"));

      await expect(
        copyIfNotExists("src/file.txt", "/outside/file.txt"),
      ).rejects.toBeInstanceOf(ContainedPathError);
      expect(mockWrite).not.toHaveBeenCalled();
    });
  });

  describe("initializeUserEnvironment", () => {
    it("should skip initialization if already initialized", async () => {
      const mockAccess = vi.mocked(fs.access);
      const mockMkdir = mockEnsureDir;
      const mockWriteFile = mockWrite;

      mockAccess.mockResolvedValue(undefined);

      await initializeUserEnvironment();

      const FORGE_ENABLED_MARKER = path.join(CLAUDE_DIR, "FORGE-ENABLED");

      expect(mockAccess).toHaveBeenCalledTimes(1);
      expect(mockAccess).toHaveBeenCalledWith(FORGE_ENABLED_MARKER);
      expect(mockMkdir).not.toHaveBeenCalled();
      expect(copyCalls()).toHaveLength(0);
      expect(mockWriteFile).not.toHaveBeenCalled();
    });

    it("should create runtime directories on first run", async () => {
      const mockAccess = vi.mocked(fs.access);
      const mockMkdir = mockEnsureDir;
      const mockWriteFile = mockWrite;

      let accessCallCount = 0;
      mockAccess.mockImplementation(async () => {
        accessCallCount++;
        if (accessCallCount === 1) {
          throw new Error("ENOENT");
        }
        throw new Error("ENOENT");
      });

      mockMkdir.mockResolvedValue("/project/dir");
      mockWriteFile.mockResolvedValue(undefined);

      await initializeUserEnvironment();

      const expectedDirs = [
        path.join(CLAUDE_DIR, "memory"),
        path.join(CLAUDE_DIR, "checkpoints"),
        path.join(CLAUDE_DIR, "features"),
        path.join(CLAUDE_DIR, "reports"),
        path.join(CLAUDE_DIR, "state"),
      ];

      expect(mockMkdir).toHaveBeenCalledTimes(expectedDirs.length);
      for (const dir of expectedDirs) {
        expect(mockMkdir).toHaveBeenCalledWith(process.cwd(), rel(dir));
      }
    });

    it("should copy template files if they exist", async () => {
      const mockAccess = vi.mocked(fs.access);
      const mockMkdir = mockEnsureDir;
      const mockWriteFile = mockWrite;

      let accessCallCount = 0;
      mockAccess.mockImplementation(async () => {
        accessCallCount++;
        if (accessCallCount === 1) {
          throw new Error("ENOENT"); // FORGE-ENABLED doesn't exist
        }
        if (accessCallCount === 2) {
          return undefined; // VISION.template.md exists
        }
        if (accessCallCount === 3) {
          throw new Error("ENOENT"); // VISION.md doesn't exist
        }
        if (accessCallCount === 4) {
          return undefined; // state.json.template exists
        }
        if (accessCallCount === 5) {
          throw new Error("ENOENT"); // state.json doesn't exist
        }
        throw new Error("ENOENT");
      });

      mockMkdir.mockResolvedValue("/project/dir");
      mockWriteFile.mockResolvedValue(undefined);

      await initializeUserEnvironment();

      expect(copyCalls()).toHaveLength(2);
      expect(mockRead).toHaveBeenCalledWith(
        process.cwd(),
        ".claude/VISION.template.md",
        { maxBytes: expect.any(Number) },
      );
      expect(mockWriteFile).toHaveBeenCalledWith(
        process.cwd(),
        ".claude/VISION.md",
        "template content",
        { mode: "create", maxBytes: expect.any(Number) },
      );
      expect(mockRead).toHaveBeenCalledWith(
        process.cwd(),
        ".claude/state.json.template",
        { maxBytes: expect.any(Number) },
      );
      expect(mockWriteFile).toHaveBeenCalledWith(
        process.cwd(),
        ".claude/forge/state.json",
        "template content",
        { mode: "create", maxBytes: expect.any(Number) },
      );
    });

    it("should skip copying if template files don't exist", async () => {
      const mockAccess = vi.mocked(fs.access);
      const mockMkdir = mockEnsureDir;
      const mockWriteFile = mockWrite;

      mockAccess.mockImplementation(async () => {
        throw new Error("ENOENT");
      });

      mockMkdir.mockResolvedValue("/project/dir");
      mockWriteFile.mockResolvedValue(undefined);

      await initializeUserEnvironment();

      expect(copyCalls()).toHaveLength(0);
    });

    it("should skip copying if destination files already exist", async () => {
      const mockAccess = vi.mocked(fs.access);
      const mockMkdir = mockEnsureDir;
      const mockWriteFile = mockWrite;

      let accessCallCount = 0;
      mockAccess.mockImplementation(async () => {
        accessCallCount++;
        if (accessCallCount === 1) {
          throw new Error("ENOENT"); // FORGE-ENABLED doesn't exist
        }
        // All other files exist (templates and destinations)
        return undefined;
      });

      mockMkdir.mockResolvedValue("/project/dir");
      mockWriteFile.mockResolvedValue(undefined);

      await initializeUserEnvironment();

      expect(copyCalls()).toHaveLength(0);
    });

    it("should create FORGE-ENABLED marker with correct metadata", async () => {
      const mockAccess = vi.mocked(fs.access);
      const mockMkdir = mockEnsureDir;
      const mockWriteFile = mockWrite;

      const mockDate = new Date("2026-02-06T12:00:00Z");
      vi.useFakeTimers();
      vi.setSystemTime(mockDate);

      mockAccess.mockImplementation(async () => {
        throw new Error("ENOENT");
      });

      mockMkdir.mockResolvedValue("/project/dir");
      mockWriteFile.mockResolvedValue(undefined);

      await initializeUserEnvironment();

      const expectedContent = JSON.stringify(
        {
          initialized: mockDate.toISOString(),
          version: "3.0.0",
        },
        null,
        2,
      );

      expect(mockWriteFile).toHaveBeenCalledWith(
        process.cwd(),
        MARKER_REL,
        expectedContent,
        { mode: "replace", maxBytes: expect.any(Number) },
      );

      vi.useRealTimers();
    });

    it("should handle errors during directory creation gracefully", async () => {
      const mockAccess = vi.mocked(fs.access);
      const mockMkdir = mockEnsureDir;
      const mockWriteFile = mockWrite;

      mockAccess.mockImplementation(async () => {
        throw new Error("ENOENT");
      });

      let mkdirCallCount = 0;
      mockMkdir.mockImplementation(async () => {
        mkdirCallCount++;
        if (mkdirCallCount === 2) {
          throw new Error("Permission denied");
        }
        return "/project/dir";
      });

      mockWriteFile.mockResolvedValue(undefined);

      await expect(initializeUserEnvironment()).resolves.not.toThrow();

      expect(mockWriteFile).toHaveBeenCalledWith(
        process.cwd(),
        MARKER_REL,
        expect.stringMatching(/"initialized":/),
        { mode: "replace", maxBytes: expect.any(Number) },
      );
    });
  });

  describe("isInitialized", () => {
    it("should return true if marker file exists", async () => {
      const mockAccess = vi.mocked(fs.access);
      mockAccess.mockResolvedValueOnce(undefined);

      const result = await isInitialized();

      const FORGE_ENABLED_MARKER = path.join(CLAUDE_DIR, "FORGE-ENABLED");
      expect(result).toBe(true);
      expect(mockAccess).toHaveBeenCalledWith(FORGE_ENABLED_MARKER);
    });

    it("should return false if marker file does not exist", async () => {
      const mockAccess = vi.mocked(fs.access);
      mockAccess.mockRejectedValueOnce(new Error("ENOENT"));

      const result = await isInitialized();

      const FORGE_ENABLED_MARKER = path.join(CLAUDE_DIR, "FORGE-ENABLED");
      expect(result).toBe(false);
      expect(mockAccess).toHaveBeenCalledWith(FORGE_ENABLED_MARKER);
    });
  });

  describe("getInitializationInfo", () => {
    it("should return initialization metadata if marker exists", async () => {
      const mockReadFile = vi.mocked(fs.readFile);
      const mockData = {
        initialized: "2026-02-06T12:00:00Z",
        version: "3.0.0",
      };

      mockReadFile.mockResolvedValueOnce(JSON.stringify(mockData));

      const result = await getInitializationInfo();

      const FORGE_ENABLED_MARKER = path.join(CLAUDE_DIR, "FORGE-ENABLED");
      expect(result).toEqual(mockData);
      expect(mockReadFile).toHaveBeenCalledWith(FORGE_ENABLED_MARKER, "utf-8");
    });

    it("should return null if marker file does not exist", async () => {
      const mockReadFile = vi.mocked(fs.readFile);
      mockReadFile.mockRejectedValueOnce(new Error("ENOENT"));

      const result = await getInitializationInfo();

      expect(result).toBeNull();
    });

    it("should return null if marker file contains invalid JSON", async () => {
      const mockReadFile = vi.mocked(fs.readFile);
      mockReadFile.mockResolvedValueOnce("invalid json {" as any);

      const result = await getInitializationInfo();

      expect(result).toBeNull();
    });

    it("should handle read permission errors", async () => {
      const mockReadFile = vi.mocked(fs.readFile);
      mockReadFile.mockRejectedValueOnce(new Error("EACCES"));

      const result = await getInitializationInfo();

      expect(result).toBeNull();
    });
  });

  describe("edge cases and integration", () => {
    it("should handle process.cwd() being called for relative paths", async () => {
      const mockAccess = vi.mocked(fs.access);
      const mockMkdir = mockEnsureDir;
      const mockWriteFile = mockWrite;
      const mockCwd = "/home/user/project";

      vi.spyOn(process, "cwd").mockReturnValue(mockCwd);

      mockAccess.mockImplementation(async () => {
        throw new Error("ENOENT");
      });

      mockMkdir.mockResolvedValue("/project/dir");
      mockWriteFile.mockResolvedValue(undefined);

      await initializeUserEnvironment();

      expect(mockWriteFile).toHaveBeenCalledWith(
        process.cwd(),
        MARKER_REL,
        expect.stringMatching(/"initialized":/),
        { mode: "replace", maxBytes: expect.any(Number) },
      );
    });

    it("should maintain correct state across multiple initialization attempts", async () => {
      const mockAccess = vi.mocked(fs.access);
      const mockMkdir = mockEnsureDir;
      const mockWriteFile = mockWrite;

      // First run - not initialized
      mockAccess.mockRejectedValue(new Error("ENOENT"));
      mockMkdir.mockResolvedValue("/project/dir");
      mockWriteFile.mockResolvedValue(undefined);

      await initializeUserEnvironment();

      expect(mockWriteFile).toHaveBeenCalledTimes(1);

      vi.clearAllMocks();

      // Second run - already initialized
      mockAccess.mockResolvedValue(undefined);

      await initializeUserEnvironment();

      expect(mockWriteFile).not.toHaveBeenCalled();
    });

    it("should handle partial initialization gracefully", async () => {
      const mockAccess = vi.mocked(fs.access);
      const mockMkdir = mockEnsureDir;
      const mockWriteFile = mockWrite;

      mockAccess.mockImplementation(async () => {
        throw new Error("ENOENT");
      });

      let mkdirCallCount = 0;
      mockMkdir.mockImplementation(async () => {
        mkdirCallCount++;
        if (mkdirCallCount === 3) {
          throw new Error("Disk full");
        }
        return "/project/dir";
      });

      mockWriteFile.mockResolvedValue(undefined);

      await expect(initializeUserEnvironment()).resolves.not.toThrow();

      expect(mockWriteFile).toHaveBeenCalledWith(
        process.cwd(),
        MARKER_REL,
        expect.stringMatching(/"initialized":/),
        { mode: "replace", maxBytes: expect.any(Number) },
      );
    });

    it("should respect file system case sensitivity", async () => {
      const mockAccess = vi.mocked(fs.access);
      const mockMkdir = mockEnsureDir;
      const mockWriteFile = mockWrite;

      mockAccess.mockImplementation(async () => {
        throw new Error("ENOENT");
      });

      mockMkdir.mockResolvedValue("/project/dir");
      mockWriteFile.mockResolvedValue(undefined);

      await initializeUserEnvironment();

      expect(mockWriteFile).toHaveBeenCalledWith(
        process.cwd(),
        expect.stringContaining("FORGE-ENABLED"),
        expect.stringMatching(/"initialized":/),
        expect.objectContaining({ mode: "replace" }),
      );

      const createDirCalls = mockMkdir.mock.calls;
      expect(createDirCalls.some((call) => call[1].includes("memory"))).toBe(
        true,
      );
      expect(
        createDirCalls.some((call) => call[1].includes("checkpoints")),
      ).toBe(true);
    });
  });
});
