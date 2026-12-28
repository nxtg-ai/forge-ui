/**
 * The folder of a project that is moved away while forge-ui runs: the windows hear of it, and no write
 * makes it anew. NEXUS: GoPMO 1.18.7.7.38.
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StateManager } from "../../core/state";
import { ensureDirInside, readInside, replaceInside, writeInside } from "../../services/contained-fs";
import { watchOpenFolder } from "../open-folder-watch";

vi.unmock("fs");
vi.unmock("fs/promises");

let base: string;
let shop: string;
beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "forge-moved-"));
  shop = path.join(base, "shop");
  fs.mkdirSync(shop);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

describe("a project folder that was moved away", () => {
  it("is not made anew by the state, which is saved every minute", async () => {
    const manager = new StateManager(shop);
    await manager.initialize();
    fs.renameSync(shop, `${shop}-moved`);
    await expect(manager.saveState()).rejects.toThrow(`The project folder is not there any more: ${shop}`);
    expect(fs.readdirSync(base)).toEqual(["shop-moved"]);
  });

  it("is not made anew by any kind of write, and reads as empty", async () => {
    fs.renameSync(shop, `${shop}-moved`);
    const gone = `The project folder is not there any more: ${shop}`;
    await expect(writeInside(shop, ".claude/a.json", "{}", { maxBytes: 100 })).rejects.toThrow(gone);
    await expect(replaceInside(shop, ".claude/a.json", "{}", { maxBytes: 100 })).rejects.toThrow(gone);
    await expect(ensureDirInside(shop, ".claude")).rejects.toThrow(gone);
    expect(await ensureDirInside(shop, ".claude", { create: false })).toBeNull();
    expect(await readInside(shop, ".claude/a.json", { maxBytes: 100 })).toBeNull();
    expect(fs.readdirSync(base)).toEqual(["shop-moved"]);
  });

  it("is said once when it goes and once when it is back", async () => {
    let told = 0;
    const stop = watchOpenFolder(() => shop, () => told++, 10);
    const quiet = () => new Promise((ok) => setTimeout(ok, 120));
    await quiet();
    expect(told).toBe(0);
    fs.renameSync(shop, `${shop}-moved`);
    await vi.waitFor(() => expect(told).toBe(1));
    await quiet();
    expect(told).toBe(1);
    fs.renameSync(`${shop}-moved`, shop);
    await vi.waitFor(() => expect(told).toBe(2));
    stop();
  });
});
