import type { BrowserWindow } from "electron";
import { app } from "electron";
import { importPaths, listClips } from "./services/clips";
import { engineSupervisor } from "./services/engine-supervisor";
import { mediaUrl } from "./services/media-server";
import { resolveBinaries, runBinary } from "../engine/ffmpeg";
import { join } from "node:path";
import { DEFAULT_REFINE_SETTINGS } from "../../shared/refine-params";

export async function runSmoke(window: BrowserWindow): Promise<void> {
  const lines: string[] = [];
  const record = (name: string, value: unknown) => {
    lines.push(`SMOKE ${name} ${JSON.stringify(value)}`);
  };

  try {
    await new Promise<void>((resolve) => {
      if (window.webContents.isLoading()) window.webContents.once("did-finish-load", () => resolve());
      else resolve();
    });

    const isolation = (await window.webContents.executeJavaScript(
      `({ hasRequire: typeof require !== "undefined", hasProcess: typeof process !== "undefined", hasApi: typeof window.api === "object" })`,
    )) as { hasRequire: boolean; hasProcess: boolean; hasApi: boolean };
    record("isolation", isolation);

    const ui = (await window.webContents.executeJavaScript(
      `({ title: document.title, hasImport: document.body.innerText.includes("Import"), hasInspector: document.body.innerText.includes("Remove Background") })`,
    )) as Record<string, unknown>;
    record("ui", ui);

    if (window.isMaximized()) window.unmaximize();
    window.setSize(1100, 700);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const overflow = (await window.webContents.executeJavaScript(
      `({ width: window.innerWidth, height: window.innerHeight, scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth, scrollHeight: document.documentElement.scrollHeight, clientHeight: document.documentElement.clientHeight, offenders: [...document.querySelectorAll("aside, main, section, div")].filter((el) => el.scrollWidth > el.clientWidth + 1).slice(0, 8).map((el) => { const widest = [...el.querySelectorAll("*")].map((child) => ({ cls: String(child.className).slice(0, 70), text: (child.textContent ?? "").slice(0, 40), width: child.getBoundingClientRect().width, scrollWidth: child.scrollWidth })).sort((a, b) => b.width - a.width)[0]; return { cls: String(el.className).slice(0, 90), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, text: (el.textContent ?? "").slice(0, 50), widest }; }) })`,
    )) as Record<string, unknown>;
    record("layout1100x700", overflow);

    const guards = (await window.webContents.executeJavaScript(
      `(async () => {
        let network = "allowed";
        try { await fetch("https://example.com/", { mode: "no-cors" }); } catch { network = "blocked"; }
        let traversal = 0;
        try { const response = await fetch("app://bundle/../../package.json"); traversal = response.status; } catch { traversal = -1; }
        return { network, traversal };
      })()`,
    )) as Record<string, unknown>;
    record("guards", guards);

    const reloaded = new Promise<void>((resolve) => window.webContents.once("did-finish-load", () => resolve()));
    window.webContents.forcefullyCrashRenderer();
    await Promise.race([reloaded, new Promise((resolve) => setTimeout(resolve, 8000))]);
    const recovered = (await window.webContents.executeJavaScript(
      `document.body.innerText.includes("BG Remover")`,
    ).catch(() => false)) as boolean;
    record("rendererRecovery", recovered);

    await new Promise((resolve) => setTimeout(resolve, 1500));
    const metrics = app.getAppMetrics().map((metric) => ({
      type: metric.type,
      cpu: Number(metric.cpu.percentCPUUsage.toFixed(1)),
      memoryMB: Math.round(metric.memory.workingSetSize / 1024),
    }));
    record("metrics", metrics);

    const bridge = (await window.webContents.executeJavaScript(
      `(async () => { const samples = []; for (let i = 0; i < 20; i++) { const t = performance.now(); await window.api.invoke("app:ping", { sentAt: Date.now() }); samples.push(performance.now() - t); } samples.sort((a,b)=>a-b); return { avg: samples.reduce((a,b)=>a+b,0)/samples.length, p95: samples[Math.floor(samples.length*0.95)] }; })()`,
    )) as { avg: number; p95: number };
    record("bridge", bridge);

    await engineSupervisor.ensureStarted();
    const bench = await engineSupervisor.bench(50, 4 * 1024 * 1024);
    record("engine", bench);

    const modeSwitch = (await window.webContents.executeJavaScript(
      `(async () => { const eco = await window.api.invoke("settings:update", { resourceMode: "eco" }); await window.api.invoke("engine:bench", { iterations: 5, bytes: 65536 }); const back = await window.api.invoke("settings:update", { resourceMode: "balanced" }); return { eco: eco.ok ? eco.data.resourceMode : null, restored: back.ok ? back.data.resourceMode : null }; })()`,
    )) as Record<string, unknown>;
    record("resourceMode", modeSwitch);

    await window.webContents.executeJavaScript(
      `(() => { window.__engineStatuses = []; window.api.subscribe("engine:status", (p) => window.__engineStatuses.push(p.status)); })()`,
    );
    const pendingDelay = engineSupervisor.call("delay", { ms: 5000 }).catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const killed = engineSupervisor.kill();
    const delayError = await pendingDelay;
    const errorCode =
      delayError && typeof delayError === "object" && "code" in delayError
        ? String((delayError as { code: unknown }).code)
        : "NONE";
    const restartDeadline = Date.now() + 8000;
    while (engineSupervisor.getStatus() !== "running" && Date.now() < restartDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const pingAfterRestart = await engineSupervisor.call("ping", {}, 2000).then(() => true, () => false);
    const statuses = (await window.webContents.executeJavaScript(`window.__engineStatuses`)) as string[];
    record("engineCrash", { killed, errorCode, restarted: engineSupervisor.getStatus(), pingAfterRestart, statuses });

    const direct = (await window.webContents.executeJavaScript(
      `(async () => {
        window.__port = null;
        const got = new Promise((resolve) => {
          window.addEventListener("message", (event) => {
            if (event.data && event.data.type === "bg-engine-port" && event.ports[0]) { resolve(event.ports[0]); }
          });
        });
        await window.api.invoke("engine:port", {});
        const port = await got;
        port.start();
        const bytes = 4 * 1024 * 1024;
        const rounds = 16;
        const started = performance.now();
        for (let index = 0; index < rounds; index++) {
          const buf = new Uint8Array(bytes);
          await new Promise((resolve) => {
            const id = "b" + index;
            const timer = setTimeout(resolve, 5000);
            const handler = (event) => {
              if (event.data && event.data.kind === "response" && event.data.id === id) {
                clearTimeout(timer);
                port.removeEventListener("message", handler);
                resolve();
              }
            };
            port.addEventListener("message", handler);
            port.postMessage({ kind: "request", id, payload: buf });
          });
        }
        const seconds = (performance.now() - started) / 1000;
        return { throughputMBps: (bytes * rounds) / (1024 * 1024) / seconds };
      })()`,
    )) as { throughputMBps: number };
    record("directPort", direct);

    if (process.env.BG_SMOKE_FIXTURES === "1") {
      const fixtures = ["counter-24.mp4", "counter-2997.mp4", "counter-10bit.mov", "counter-audio.mp4"];
      const binaries = resolveBinaries(
        app.isPackaged ? join(process.resourcesPath, "bin") : join(app.getAppPath(), "resources", "bin"),
      );
      const rows: Array<Record<string, unknown>> = [];
      for (const name of fixtures) {
        const path = join(app.getAppPath(), "tests", "fixtures", name);
        const probe = (await engineSupervisor.call("media:probe", { path }, 900_000)) as {
          frameCount: number;
          fps: { num: number; den: number };
          width: number;
          bitDepth: number;
          audio: unknown[];
          vfr: boolean;
        };
        const counted = await runBinary(binaries.ffprobe, {
          args: ["-v", "error", "-select_streams", "v:0", "-count_packets", "-show_entries", "stream=nb_read_packets", "-of", "json", path],
          timeoutMs: 60_000,
        });
        const packets = (JSON.parse(counted.stdout) as { streams?: Array<{ nb_read_packets: string }> }).streams?.[0]?.nb_read_packets ?? "0";
        rows.push({
          name,
          probe: probe.frameCount,
          decoded: Number(packets),
          fps: probe.fps.num / probe.fps.den,
          bitDepth: probe.bitDepth,
          audio: probe.audio.length,
          vfr: probe.vfr,
        });
      }
      record("fixtures", rows);
    }

    if (process.env.BG_SMOKE_SEG === "1" && process.env.BG_SMOKE_CLIP) {
      const imported = await importPaths([process.env.BG_SMOKE_CLIP]);
      const clipId = imported.results[0]?.clipId;
      record("segImport", imported.results);
      if (clipId) {
        const deadline = Date.now() + 180_000;
        let summary = listClips().find((clip) => clip.id === clipId);
        while (summary && summary.proxyState !== "ready" && summary.proxyState !== "failed" && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 500));
          summary = listClips().find((clip) => clip.id === clipId);
        }
        record("segProxy", { state: summary?.proxyState, error: summary?.error });
        const probe = summary?.probe;
        if (probe && summary?.proxyState === "ready") {
          const proxyPath = join(app.getPath("userData"), "cache", "proxies", `${clipId}.mp4`);
          const prepared = (await engineSupervisor.call(
            "seg:prepareFrame",
            {
              clipId,
              proxyPath,
              frame: 0,
              fpsNum: probe.fps.num,
              fpsDen: probe.fps.den,
              sourceWidth: probe.width,
              sourceHeight: probe.height,
              priority: "user",
            },
            120_000,
          )) as Record<string, unknown>;
          record("segPrepare", prepared);
          const decoded = (await engineSupervisor.call(
            "seg:decode",
            {
              clipId,
              frame: 0,
              points: [{ x: probe.width * Number(process.env.BG_SMOKE_SEG_X ?? 0.5), y: probe.height * Number(process.env.BG_SMOKE_SEG_Y ?? 0.5), label: 1 }],
              box: null,
              strokes: [],
              fpsNum: probe.fps.num,
              fpsDen: probe.fps.den,
              sourceWidth: probe.width,
              sourceHeight: probe.height,
            },
            120_000,
          )) as { candidates?: Array<{ mask?: Uint8Array; score?: number; bbox?: unknown }>; decodeMs?: number };
          const candidate = decoded.candidates?.[0];
          let foreground = 0;
          if (candidate?.mask) for (let index = 0; index < candidate.mask.length; index += 1) if ((candidate.mask[index] ?? 0) >= 128) foreground += 1;
          record("segDecode", { score: candidate?.score, decodeMs: decoded.decodeMs, bbox: candidate?.bbox, foreground });
          const autoRes = (await engineSupervisor.call(
            "seg:autoDetect",
            {
              clipId,
              frame: 0,
              proxyPath,
              fpsNum: probe.fps.num,
              fpsDen: probe.fps.den,
              sourceWidth: probe.width,
              sourceHeight: probe.height,
            },
            30_000,
          )) as { candidate: { mask?: Uint8Array; bbox?: unknown; score?: number }; points?: unknown[]; decodeMs?: number };
          let autoFg = 0;
          if (autoRes.candidate?.mask) {
            for (let index = 0; index < autoRes.candidate.mask.length; index += 1) {
              if ((autoRes.candidate.mask[index] ?? 0) >= 128) autoFg += 1;
            }
          }
          record("segAutoDetect", {
            decodeMs: autoRes.decodeMs,
            points: autoRes.points?.length ?? 0,
            score: autoRes.candidate?.score,
            bbox: autoRes.candidate?.bbox,
            foreground: autoFg,
          });
          const tracked = (await engineSupervisor.call(
            "track:run",
            {
              clipId,
              objectId: "smoke-object",
              proxyPath,
              fpsNum: probe.fps.num,
              fpsDen: probe.fps.den,
              sourceWidth: probe.width,
              sourceHeight: probe.height,
              direction: "forward",
              anchorFrame: 0,
              minFrame: 0,
              maxFrame: Math.min(3, probe.frameCount - 1),
              promptHash: "smoke",
              promptsByFrame: [
                [0, { points: [{ x: probe.width / 2, y: probe.height / 2, label: 1 }], box: null, strokes: [] }],
              ],
            },
            300_000,
          )) as { frames: number };
          record("segTrack", tracked);
        }
      }
    }

    if (process.env.BG_SMOKE_RENDER === "1" && process.env.BG_SMOKE_CLIP) {
      const imported = await importPaths([process.env.BG_SMOKE_CLIP]);
      const clipId = imported.results[0]?.clipId;
      if (clipId) {
        const deadline = Date.now() + 180_000;
        let summary = listClips().find((clip) => clip.id === clipId);
        while (summary && summary.proxyState !== "ready" && summary.proxyState !== "failed" && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 500));
          summary = listClips().find((clip) => clip.id === clipId);
        }
        const probe = summary?.probe;
        if (probe && summary?.proxyState === "ready") {
          const proxyPath = join(app.getPath("userData"), "cache", "proxies", `${clipId}.mp4`);
          const lastFrame = Math.min(5, probe.frameCount - 1);
          await engineSupervisor.call("seg:prepareFrame", {
            clipId,
            proxyPath,
            frame: 0,
            fpsNum: probe.fps.num,
            fpsDen: probe.fps.den,
            sourceWidth: probe.width,
            sourceHeight: probe.height,
          }, 120_000);
          await engineSupervisor.call("track:run", {
            clipId,
            objectId: "smoke-render",
            proxyPath,
            fpsNum: probe.fps.num,
            fpsDen: probe.fps.den,
            sourceWidth: probe.width,
            sourceHeight: probe.height,
            direction: "forward",
            anchorFrame: 0,
            minFrame: 0,
            maxFrame: lastFrame,
            promptHash: "smoke",
            promptsByFrame: [[0, { points: [{ x: probe.width * 0.62, y: probe.height * 0.48, label: 1 }], box: null, strokes: [] }]],
          }, 300_000);
          const outputPath = join(app.getPath("userData"), "temp", `smoke-${Date.now()}.mov`);
          const rendered = (await engineSupervisor.call("render:run", {
            clipId,
            sourcePath: summary.path,
            outputPath,
            outputFormat: "prores4444",
            objectIds: ["smoke-render"],
            width: probe.width,
            height: probe.height,
            fps: probe.fps,
            startFrame: 0,
            endFrame: lastFrame,
            bitDepth: probe.bitDepth > 8 ? 16 : 8,
            timecode: probe.timecode,
            refine: { ...DEFAULT_REFINE_SETTINGS, tier: "fast", decontaminate: false, stabilize: false },
            background: { kind: "transparent" },
            includeAudio: false,
            audioOffsetSec: 0,
          }, 600_000)) as { outputPath: string; bytes: number; framesOut: number; verified: boolean };
          record("render", rendered);
          const binaries = resolveBinaries(
            app.isPackaged ? join(process.resourcesPath, "bin") : join(app.getAppPath(), "resources", "bin"),
          );
          const check = await runBinary(binaries.ffprobe, {
            args: ["-v", "error", "-count_frames", "-show_entries", "stream=nb_read_frames,width,height,pix_fmt", "-of", "json", outputPath],
            timeoutMs: 120_000,
          });
          record("renderProbe", JSON.parse(check.stdout));
          const compositePath = join(app.getPath("userData"), "temp", `smoke-${Date.now()}.mp4`);
          const composite = (await engineSupervisor.call("render:run", {
            clipId,
            sourcePath: summary.path,
            outputPath: compositePath,
            outputFormat: "h264",
            objectIds: ["smoke-render"],
            width: probe.width,
            height: probe.height,
            fps: probe.fps,
            startFrame: 0,
            endFrame: lastFrame,
            bitDepth: 8,
            timecode: probe.timecode,
            refine: { ...DEFAULT_REFINE_SETTINGS, tier: "fast", decontaminate: false, stabilize: false },
            background: { kind: "solid", hex: "#00b140" },
            includeAudio: probe.audio.length > 0,
            audioOffsetSec: 0,
          }, 600_000)) as { outputPath: string; bytes: number; framesOut: number; verified: boolean };
          record("renderComposite", composite);
          const compositeProbe = await runBinary(binaries.ffprobe, {
            args: ["-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height", "-of", "json", compositePath],
            timeoutMs: 120_000,
          });
          record("renderCompositeProbe", JSON.parse(compositeProbe.stdout));
        }
      }
    }

    const fixture = process.env.BG_SMOKE_CLIP;
    if (fixture) {
      const imported = await importPaths([fixture]);
      record("import", imported.results);
      const clipId = imported.results[0]?.clipId;
      if (clipId) {
        const deadline = Date.now() + 180_000;
        let summary = listClips().find((clip) => clip.id === clipId);
        while (summary && summary.proxyState !== "ready" && summary.proxyState !== "failed" && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 500));
          summary = listClips().find((clip) => clip.id === clipId);
        }
        record("clip", { proxyState: summary?.proxyState, frameCount: summary?.probe?.frameCount, fps: summary?.probe?.fps });
        
        if ((process.env.BG_SMOKE_CLICK === "1" || process.env.BG_SMOKE_EXPORT_CLICK === "1") && clipId) {
          await window.webContents.executeJavaScript(
            `(async () => { await window.api.invoke("settings:update", { lastClipId: ${JSON.stringify(clipId)} }); window.location.reload(); })()`,
          );
          await new Promise((resolve) => setTimeout(resolve, 2500));
        }
        if ((process.env.BG_SMOKE_JOB === "1" || process.env.BG_SMOKE_CLICK === "1") && summary?.probe && summary.proxyState === "ready") {
          const probe = summary.probe;
          if (process.env.BG_SMOKE_JOB === "1") await window.webContents.executeJavaScript(
            `(async () => {
              const call = async (channel, input) => {
                const result = await window.api.invoke(channel, input);
                if (!result.ok) throw new Error(channel + ": " + result.error.message);
                return result.data;
              };
              await call("objects:save", {
                clipId: ${JSON.stringify(clipId)},
                objects: [{
                  id: "smoke-ui-object",
                  clipId: ${JSON.stringify(clipId)},
                  name: "Smoke object",
                  color: "#38bdf8",
                  order: 0,
                  locked: false,
                  visible: true,
                  solo: false,
                  startFrame: 0,
                  endFrame: ${probe.frameCount - 1},
                  prompts: [{ frame: 0, kind: "point", payload: { x: ${probe.width / 2}, y: ${probe.height / 2} }, label: 1, seq: 0 }]
                }]
              });
              const {
                job
              } = await call("jobs:enqueue", {
                type: ${JSON.stringify(process.env.BG_SMOKE_RENDER_ONLY === "1" ? "render" : "process")},
                clipId: ${JSON.stringify(clipId)},
                priority: 5,
                params: {
                  clipId: ${JSON.stringify(clipId)},
                  objectIds: ["smoke-ui-object"],
                  format: ${JSON.stringify(process.env.BG_SMOKE_FORMAT ?? "prores4444")},
                  scope: ${JSON.stringify(process.env.BG_SMOKE_SCOPE ?? "combined")},
                  bitDepth: "auto",
                  includeAudio: false,
                  outputName: "smoke-ui",
                  template: "{clip}_{object}_{format}",
                  startFrame: 0,
                  endFrame: ${process.env.BG_SMOKE_FULL_RANGE === "1" ? probe.frameCount - 1 : 2},
                  refine: ${JSON.stringify(DEFAULT_REFINE_SETTINGS)},
                  background: { kind: "transparent" }
                }
              });
              const deadline = Date.now() + 180000;
              while (Date.now() < deadline) {
                const list = await call("jobs:list", {});
                const current = list.jobs.find((item) => item.id === job.id);
                if (current && (current.state === "done" || current.state === "failed")) {
                  const outputs = await call("outputs:list", { jobId: job.id });
                  return { state: current.state, error: current.error, outputs: outputs.outputs };
                }
                await new Promise((resolve) => setTimeout(resolve, 500));
              }
              return { state: "timeout" };
            })()`,
          ).then((result) => record("job", result));
          const click = (await window.webContents.executeJavaScript(
            `(async () => {
              window.__uiErrors = [];
              window.addEventListener("unhandledrejection", (event) => window.__uiErrors.push(String(event.reason)));
              window.addEventListener("error", (event) => window.__uiErrors.push(String(event.message)));
              await new Promise((resolve) => setTimeout(resolve, 400));
              const targetClipName = ${JSON.stringify((process.env.BG_SMOKE_CLIP ?? "").split(/[\\/]/).pop() ?? "")};
              const targetTab = [...document.querySelectorAll("header [role='button']")].find(
                (el) => el.getAttribute("title") === targetClipName,
              );
              if (targetTab) {
                targetTab.click();
                await new Promise((resolve) => setTimeout(resolve, 600));
              }
              await new Promise((resolve) => setTimeout(resolve, 900));
              const video = document.querySelector("video");
              if (!video || video.videoWidth <= 0) {
                return {
                  clicked: false,
                  reason: "no video",
                  info: {
                    videoCount: document.querySelectorAll("video").length,
                    video: video ? { src: video.currentSrc, readyState: video.readyState, networkState: video.networkState, width: video.videoWidth, height: video.videoHeight, error: video.error ? video.error.message : null } : null,
                    text: document.body.innerText.slice(0, 240)
                  }
                };
              }
              const container = video.parentElement;
              const rect = video.getBoundingClientRect();
              const x = rect.left + rect.width / 2;
              const y = rect.top + rect.height / 2;
              const allPrompts = async () => {
                const clips = await window.api.invoke("clips:list", {});
                if (!clips.ok) return 0;
                let total = 0;
                for (const clip of clips.data.clips) {
                  const result = await window.api.invoke("objects:list", { clipId: clip.id });
                  if (result.ok) total += result.data.objects.reduce((sum, object) => sum + object.prompts.length, 0);
                }
                return total;
              };
              const resetBtn = [...document.querySelectorAll("button")].find(
                (btn) => btn.getAttribute("aria-label") === "Reset selection" || btn.title === "Reset selection",
              );
              if (resetBtn && !resetBtn.disabled) {
                resetBtn.click();
                await new Promise((resolve) => setTimeout(resolve, 400));
              }
              const count = await allPrompts();
              const downEvent = new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: x, clientY: y, pointerId: 1 });
              const downAllowed = container.dispatchEvent(downEvent);
              container.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, button: 0, buttons: 0, clientX: x, clientY: y, pointerId: 1 }));
              container.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }));
              const markers = { downAllowed, defaultPrevented: downEvent.defaultPrevented, subjectPanel: document.body.innerText.toUpperCase().includes("SUBJECT") };
              const deadline = Date.now() + 30000;
              while (Date.now() < deadline) {
                const prompts = await allPrompts();
                if (prompts > count) {
                  const resultButton = [...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Result");
                  resultButton?.click();
                  await new Promise((resolve) => setTimeout(resolve, 1800));
                  const preview = [...document.querySelectorAll("canvas")].find((item) => item.width > 0 && item.style.display !== "none");
                  let previewPixels = 0;
                  let subjectPixels = 0;
                  if (preview) {
                    try {
                      const data = preview.getContext("2d").getImageData(0, 0, preview.width, preview.height).data;
                      for (let index = 0; index < data.length; index += 4000) {
                        if ((data[index + 3] ?? 0) > 0) previewPixels += 1;
                        const r = data[index] ?? 0;
                        const g = data[index + 1] ?? 0;
                        const b = data[index + 2] ?? 0;
                        const checker = (Math.abs(r - 20) <= 3 && Math.abs(g - 20) <= 3 && Math.abs(b - 22) <= 3) || (Math.abs(r - 31) <= 3 && Math.abs(g - 31) <= 3 && Math.abs(b - 35) <= 3);
                        if (!checker) subjectPixels += 1;
                      }
                    } catch (error) {
                      return { clicked: true, prompts, added: prompts - count, previewError: String(error) };
                    }
                  }
                  return { clicked: true, prompts, added: prompts - count, previewPixels, subjectPixels, result: Boolean(resultButton), previewWidth: preview?.width ?? 0, previewHeight: preview?.height ?? 0 };
                }
                await new Promise((resolve) => setTimeout(resolve, 250));
              }
              return { clicked: false, reason: "no prompt committed", markers, errors: window.__uiErrors, text: document.body.innerText.slice(-500) };
            })()`,
          )) as Record<string, unknown>;
          record("uiClick", click);
        }
        if (process.env.BG_SMOKE_EXPORT_CLICK === "1" && summary?.proxyState === "ready") {
          const exported = (await window.webContents.executeJavaScript(
            `(async () => {
              const call = async (channel, input) => {
                const result = await window.api.invoke(channel, input);
                if (!result.ok) throw new Error(channel + ": " + result.error.message);
                return result.data;
              };
              const before = (await call("jobs:list", {})).jobs.map((item) => item.id);
              if (${JSON.stringify(process.env.BG_SMOKE_BG ?? "")} === "solid") {
                const swatch = [...document.querySelectorAll("button")].find((element) => element.title === "Black");
                swatch?.click();
                await new Promise((resolve) => setTimeout(resolve, 300));
              }
              if (${JSON.stringify(process.env.BG_SMOKE_EXPORT_FMT ?? "")}) {
                const fmtBtn = [...document.querySelectorAll("button")].find(
                  (element) => element.textContent?.trim() === ${JSON.stringify(process.env.BG_SMOKE_EXPORT_FMT ?? "")},
                );
                fmtBtn?.click();
                await new Promise((resolve) => setTimeout(resolve, 200));
              }
              const button = [...document.querySelectorAll("button")].find((element) => element.textContent?.trim() === "Export video");
              if (!button) return { clicked: false, reason: "no export button", text: document.body.innerText.slice(-400) };
              if (button.disabled) return { clicked: false, reason: "export disabled", text: document.body.innerText.slice(-400) };
              button.click();
              const deadline = Date.now() + 240000;
              while (Date.now() < deadline) {
                const list = await call("jobs:list", {});
                const current = list.jobs.find((item) => !before.includes(item.id) && item.clipId === ${JSON.stringify(clipId)});
                if (current && (current.state === "done" || current.state === "failed" || current.state === "canceled")) {
                  const outputs = await call("outputs:list", { jobId: current.id });
                  return { clicked: true, state: current.state, error: current.error, outputs: outputs.outputs, text: document.body.innerText.slice(-400) };
                }
                await new Promise((resolve) => setTimeout(resolve, 500));
              }
              return { clicked: true, state: "timeout", text: document.body.innerText.slice(-400) };
            })()`,
          )) as Record<string, unknown>;
          record("exportClick", exported);
        }
        if (summary?.probe && summary.proxyState === "ready") {
          const proxyPath = join(app.getPath("userData"), "cache", "proxies", `${clipId}.mp4`);
          const binaries = resolveBinaries(
            app.isPackaged ? join(process.resourcesPath, "bin") : join(app.getAppPath(), "resources", "bin"),
          );
          const packets = await runBinary(binaries.ffprobe, {
            args: ["-v", "error", "-select_streams", "v:0", "-count_packets", "-show_entries", "stream=nb_read_packets", "-show_entries", "packet=flags", "-of", "json", proxyPath],
            timeoutMs: 60_000,
          });
          const parsed = JSON.parse(packets.stdout) as { packets?: Array<{ flags: string }>; streams?: Array<{ nb_read_packets: string }> };
          const total = parsed.packets?.length ?? 0;
          const keyframes = (parsed.packets ?? []).filter((packet) => packet.flags.includes("K")).length;
          record("proxy", { packets: total, keyframes, expected: summary.probe.frameCount });

          const frameResult = (await engineSupervisor.call("media:frame", {
            input: proxyPath,
            frame: 5,
            fpsNum: summary.probe.fps.num,
            fpsDen: summary.probe.fps.den,
            modelSize: 512,
            sourceWidth: summary.probe.width,
            sourceHeight: summary.probe.height,
          }, 60_000)) as { data: Uint8Array; width: number };
          record("frame", { bytes: frameResult.data.length, width: frameResult.width });

          const url = mediaUrl("proxies", `${clipId}.mp4`);
          const ranged = await fetch(url, { headers: { range: "bytes=100-199" } });
          record("range", { status: ranged.status, length: (await ranged.arrayBuffer()).byteLength });
        }
      }
    }
  } catch (error) {
    record("error", String(error));
  } finally {
    for (const line of lines) process.stdout.write(`${line}\n`);
    app.exit(0);
  }
}
