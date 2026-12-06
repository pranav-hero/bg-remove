import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { InferenceManager } from "../../electron/engine/infer/manager";
import type { ProviderBackend } from "../../electron/engine/infer/manager";
import type { InferProvider } from "../../electron/engine/infer/types";

describe("inference adapter", () => {
  it("falls back to next provider on load and runtime errors", async () => {
    const warnings: string[] = [];
    const attempts: InferProvider[] = [];
    const fakeBackend: ProviderBackend = {
      async create(_path, provider) {
        attempts.push(provider);
        if (provider === "dml") throw new Error("dml init failed");
        return {
          provider,
          metadata: { provider, inputs: [], outputs: [] },
          async run() {
            if (provider === "webgpu") throw new Error("webgpu runtime failed");
            return { out: { dtype: "float32", dims: [1], data: new Float32Array([42]) } };
          },
          async dispose() {},
        };
      },
    };

    const manager = new InferenceManager({ idleTimeoutMs: 0, backend: fakeBackend, onWarn: (m) => warnings.push(m) });
    const out = await manager.run(
      { modelPath: "unused.onnx", modelKey: "test-model", providers: ["dml", "webgpu", "cpu"] },
      {},
    );
    expect(out.out?.data[0]).toBe(42);
    expect(attempts).toEqual(["dml", "webgpu", "cpu"]);
    expect(manager.getRememberedProvider("test-model")).toBe("cpu");
    expect(warnings.length).toBeGreaterThanOrEqual(2);
    await manager.unloadAll();
  });

  it("loads, runs, unloads, and reloads real ONNX pointer_tpos graph with bounded memory", async () => {
    const modelPath = join(process.cwd(), "resources", "models", "sam2.1-tiny-video", "pointer_tpos.onnx");
    const manager = new InferenceManager({ idleTimeoutMs: 0 });
    const diffs = new Float32Array(16).fill(0.25);

    const first = await manager.run(
      { modelPath, modelKey: "pointer_tpos", providers: ["cpu"] },
      { normalized_diffs: { dtype: "float32", dims: [16], data: diffs } },
    );
    expect(first.pointer_pos?.dims).toEqual([16, 64]);
    await manager.unload("pointer_tpos");
    const baseline = process.memoryUsage().rss;

    const reloaded = await manager.run(
      { modelPath, modelKey: "pointer_tpos", providers: ["cpu"] },
      { normalized_diffs: { dtype: "float32", dims: [16], data: diffs } },
    );
    expect(reloaded.pointer_pos?.dims).toEqual([16, 64]);
    await manager.unloadAll();

    const after = process.memoryUsage().rss;
    const deltaRatio = Math.abs(after - baseline) / baseline;
    expect(deltaRatio).toBeLessThan(0.1);
    expect(manager.getMetrics().length).toBe(2);
  });
});
