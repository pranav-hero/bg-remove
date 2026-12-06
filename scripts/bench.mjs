import { readFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import * as ort from "onnxruntime-node";

function makeSyntheticImage(size) {
  const data = new Float32Array(1 * 3 * size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const inBox = x >= size * 0.3125 && x <= size * 0.6875 && y >= size * 0.234 && y <= size * 0.766;
      const v = inBox ? 1.5 : -1.5;
      data[y * size + x] = v;
      data[size * size + y * size + x] = v;
      data[2 * size * size + y * size + x] = v;
    }
  }
  return data;
}

function sigmoid(x) {
  return 1 / (1 + Math.exp(-x));
}

function maskIoU(logitsA, logitsB) {
  let inter = 0;
  let union = 0;
  for (let i = 0; i < logitsA.length; i += 1) {
    const a = logitsA[i] > 0;
    const b = logitsB[i] > 0;
    if (a && b) inter += 1;
    if (a || b) union += 1;
  }
  return union === 0 ? 1 : inter / union;
}

function alphaMae(logitsA, logitsB) {
  let sum = 0;
  for (let i = 0; i < logitsA.length; i += 1) {
    sum += Math.abs(sigmoid(logitsA[i]) - sigmoid(logitsB[i]));
  }
  return sum / logitsA.length;
}

async function benchSession(modelPath, ep, makeFeeds, runs = 5) {
  const loadStart = performance.now();
  const session = await ort.InferenceSession.create(modelPath, { executionProviders: [ep] });
  const loadMs = performance.now() - loadStart;
  const feeds = makeFeeds();
  const firstStart = performance.now();
  const firstOut = await session.run(feeds);
  const firstMs = performance.now() - firstStart;
  const times = [];
  for (let i = 0; i < runs; i += 1) {
    const t0 = performance.now();
    await session.run(feeds);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const p50 = times[Math.floor(times.length * 0.5)] ?? 0;
  const p95 = times[Math.floor(times.length * 0.95)] ?? 0;
  const rssMB = Math.round(process.memoryUsage().rss / 1048576);
  await session.release();
  return { loadMs: Number(loadMs.toFixed(1)), firstMs: Number(firstMs.toFixed(1)), p50Ms: Number(p50.toFixed(1)), p95Ms: Number(p95.toFixed(1)), rssMB, firstOut };
}

const hw = {
  platform: process.platform,
  arch: process.arch,
  cpus: os.cpus().length,
  cpuModel: os.cpus()[0]?.model ?? "unknown",
  ramGB: Number((os.totalmem() / 1073741824).toFixed(1)),
  freeGB: Number((os.freemem() / 1073741824).toFixed(1)),
};
console.log("HARDWARE", JSON.stringify(hw));

const candidates = process.platform === "win32" ? ["dml", "webgpu", "cpu"] : process.platform === "darwin" ? ["coreml", "cpu"] : ["cpu"];
const modelsRoot = join(process.cwd(), "resources", "models");
const samImg = makeSyntheticImage(512);
const biImg = makeSyntheticImage(1024);
const golden = JSON.parse(readFileSync(join(process.cwd(), "tests", "golden", "models-golden.json"), "utf8"));

const veCpuSession = await ort.InferenceSession.create(join(modelsRoot, "sam2.1-tiny-video", "vision_encoder.onnx"), { executionProviders: ["cpu"] });
const veCpuOut = await veCpuSession.run({ pixel_values: new ort.Tensor("float32", samImg, [1, 3, 512, 512]) });
await veCpuSession.release();

const mdCpuSession = await ort.InferenceSession.create(join(modelsRoot, "sam2.1-tiny-video", "mask_decoder.onnx"), { executionProviders: ["cpu"] });
const mdCpuOut = await mdCpuSession.run({
  feats0: veCpuOut.feats0,
  feats1: veCpuOut.feats1,
  feats2_cond: veCpuOut.feats2,
  input_points: new ort.Tensor("float32", new Float32Array([256, 256]), [1, 1, 1, 2]),
  input_labels: new ort.Tensor("int32", new Int32Array([1]), [1, 1, 1]),
});
await mdCpuSession.release();

const brCpuSession = await ort.InferenceSession.create(join(modelsRoot, "birefnet-lite", "model_fp16.onnx"), { executionProviders: ["cpu"] });
const brCpuOut = await brCpuSession.run({ input_image: new ort.Tensor("float32", biImg, [1, 3, 1024, 1024]) });
await brCpuSession.release();

const workingEps = [];
for (const ep of candidates) {
  try {
    const ve = await benchSession(
      join(modelsRoot, "sam2.1-tiny-video", "vision_encoder.onnx"),
      ep,
      () => ({ pixel_values: new ort.Tensor("float32", samImg, [1, 3, 512, 512]) }),
      3,
    );
    const md = await benchSession(
      join(modelsRoot, "sam2.1-tiny-video", "mask_decoder.onnx"),
      ep,
      () => ({
        feats0: veCpuOut.feats0,
        feats1: veCpuOut.feats1,
        feats2_cond: veCpuOut.feats2,
        input_points: new ort.Tensor("float32", new Float32Array([256, 256]), [1, 1, 1, 2]),
        input_labels: new ort.Tensor("int32", new Int32Array([1]), [1, 1, 1]),
      }),
      5,
    );
    const br = await benchSession(
      join(modelsRoot, "birefnet-lite", "model_fp16.onnx"),
      ep,
      () => ({ input_image: new ort.Tensor("float32", biImg, [1, 3, 1024, 1024]) }),
      2,
    );
    const samIou = maskIoU(md.firstOut.high_res_mask.data, mdCpuOut.high_res_mask.data);
    const biMae = alphaMae(br.firstOut.output_image.data, brCpuOut.output_image.data);
    const passParity = samIou >= 0.97 && biMae <= 0.02;
    if (passParity) workingEps.push(ep);
    console.log(
      "BENCH",
      JSON.stringify({
        ep,
        passParity,
        samIou: Number(samIou.toFixed(4)),
        biMae: Number(biMae.toFixed(5)),
        goldenIou: golden.sam2.iou,
        ve: { loadMs: ve.loadMs, firstMs: ve.firstMs, p50Ms: ve.p50Ms, p95Ms: ve.p95Ms },
        md: { loadMs: md.loadMs, firstMs: md.firstMs, p50Ms: md.p50Ms, p95Ms: md.p95Ms },
        br: { loadMs: br.loadMs, firstMs: br.firstMs, p50Ms: br.p50Ms, p95Ms: br.p95Ms },
        rssMB: br.rssMB,
      }),
    );
  } catch (error) {
    console.log("BENCH_ERR", JSON.stringify({ ep, message: error instanceof Error ? error.message : String(error) }));
  }
}

const chosen = workingEps[0] ?? "cpu";
console.log("CHOSEN_BACKEND", chosen);

const mdStab = await ort.InferenceSession.create(join(modelsRoot, "sam2.1-tiny-video", "mask_decoder.onnx"), { executionProviders: [chosen] });
const stabFeeds = {
  feats0: veCpuOut.feats0,
  feats1: veCpuOut.feats1,
  feats2_cond: veCpuOut.feats2,
  input_points: new ort.Tensor("float32", new Float32Array([256, 256]), [1, 1, 1, 2]),
  input_labels: new ort.Tensor("int32", new Int32Array([1]), [1, 1, 1]),
};
await mdStab.run(stabFeeds);
const baseRss = process.memoryUsage().rss;
let peakRss = baseRss;
for (let i = 0; i < 500; i += 1) {
  await mdStab.run(stabFeeds);
  if (i % 50 === 0) peakRss = Math.max(peakRss, process.memoryUsage().rss);
}
await mdStab.release();
const endRss = process.memoryUsage().rss;
const growthPct = ((endRss - baseRss) / baseRss) * 100;
console.log(
  "STABILITY_500",
  JSON.stringify({
    ep: chosen,
    iterations: 500,
    baseMB: Math.round(baseRss / 1048576),
    peakMB: Math.round(peakRss / 1048576),
    endMB: Math.round(endRss / 1048576),
    growthPct: Number(growthPct.toFixed(2)),
  }),
);
process.exit(0);
