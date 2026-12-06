import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  clearCacheScope,
  enforceCacheLimit,
  measureClipCache,
  measureTotalCache,
  sweepOrphanTemps,
} from "../../electron/main/services/cache-manager";

const root = mkdtempSync(join(tmpdir(), "bgremover-cache-"));

describe("cache & disk management", () => {
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("evicts oldest unprotected proxies first, protects active clips, and sweeps orphan temps", () => {
    mkdirSync(join(root, "proxies"), { recursive: true });
    mkdirSync(join(root, "thumbs"), { recursive: true });
    mkdirSync(join(root, "masks", "c1"), { recursive: true });
    mkdirSync(join(root, "masks", "c2"), { recursive: true });

    writeFileSync(join(root, "proxies", "c1.mp4"), Buffer.alloc(1024));
    writeFileSync(join(root, "proxies", "c2.mp4"), Buffer.alloc(1024));
    writeFileSync(join(root, "masks", "c1", "chunk-00000.bin"), Buffer.alloc(512));
    writeFileSync(join(root, "masks", "c2", "chunk-00000.bin"), Buffer.alloc(512));
    writeFileSync(join(root, "proxies", "c2.mp4.part-123.mp4"), Buffer.alloc(256));

    expect(sweepOrphanTemps([root])).toBe(1);
    expect(existsSync(join(root, "proxies", "c2.mp4.part-123.mp4"))).toBe(false);

    expect(measureClipCache(root, "c1").totalBytes).toBe(1536);
    expect(measureTotalCache(root).totalBytes).toBe(3072);

    const evicted = enforceCacheLimit(root, 2048, ["c1", "c2"], new Set(["c1"]));
    expect(evicted.freedBytes).toBe(1024);
    expect(existsSync(join(root, "proxies", "c1.mp4"))).toBe(true);
    expect(existsSync(join(root, "proxies", "c2.mp4"))).toBe(false);
    expect(existsSync(join(root, "masks", "c2", "chunk-00000.bin"))).toBe(true);

    clearCacheScope(root, "masks");
    expect(measureTotalCache(root).masksBytes).toBe(0);
  });
});
