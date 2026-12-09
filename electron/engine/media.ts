import { rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AppError } from "../../shared/app-error";
import type { EngineInitConfig } from "../../shared/engine-protocol";
import type { ClipProbe } from "../../shared/clip";
import { conformRate } from "../../shared/frame-math";
import { assertSupportedCodec, parseProbe } from "../../shared/probe";
import type { ProbeJson } from "../../shared/probe";
import type { Capabilities } from "./ffmpeg";
import { probeCapabilities, resolveBinaries, runBinary, runBinaryBuffer } from "./ffmpeg";
import { createEngineLogger } from "./logger";
import { letterboxRect } from "../../shared/geometry";

const log = createEngineLogger("media");

export type EngineMethod = (params: unknown, signal: AbortSignal, requestId?: string) => Promise<unknown>;
export type MethodMap = Map<string, EngineMethod>;

interface InitLookup {
  (): EngineInitConfig | null;
}

function requireInit(getInit: InitLookup): EngineInitConfig {
  const init = getInit();
  if (!init) throw new AppError("E_ENGINE", "engine is not initialized");
  return init;
}

function encoderChain(capabilities: Capabilities): string[] {
  const chain = [...capabilities.h264Hardware];
  if (capabilities.h264Software) chain.push("libx264");
  if (chain.length === 0) throw new AppError("E_ENCODER", "no usable H.264 encoder in the bundled ffmpeg");
  return chain;
}

function qualityArgs(encoder: string): string[] {
  if (encoder.includes("nvenc")) return ["-cq", "19", "-preset", "p4"];
  if (encoder.includes("videotoolbox")) return ["-q:v", "40"];
  if (encoder.includes("qsv")) return ["-global_quality", "20"];
  if (encoder.includes("amf")) return ["-quality", "balanced", "-rc", "cqp", "-qp_i", "18", "-qp_p", "18"];
  return ["-crf", "18", "-preset", "veryfast"];
}

function progressBridge(id: string, requestId?: string) {
  return (values: Record<string, string>) => {
    const outTime = Number(values.out_time_us ?? "0") / 1_000_000;
    process.parentPort?.postMessage({
      kind: "event",
      method: "progress",
      params: { id, requestId, outTime },
    });
  };
}

export function registerMediaMethods(methods: MethodMap, getInit: InitLookup): void {
  methods.set("media:init", async () => {
    const init = requireInit(getInit);
    const binaries = resolveBinaries(init.paths.binDir);
    const capabilities = await probeCapabilities(binaries, init.paths.cache);
    log.info("ffmpeg ready", { version: capabilities.version, h264: capabilities.h264Hardware });
    return { ...binaries, capabilities };
  });

  methods.set("media:capabilities", async () => {
    const init = requireInit(getInit);
    return probeCapabilities(resolveBinaries(init.paths.binDir), init.paths.cache);
  });

  methods.set("media:probe", async (params) => {
    const init = requireInit(getInit);
    const { path } = params as { path: string };
    const binaries = resolveBinaries(init.paths.binDir);
    const baseArgs = ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", "-i", path];
    const first = await runBinary(binaries.ffprobe, { args: baseArgs, timeoutMs: 120_000 });
    let json = JSON.parse(first.stdout) as ProbeJson;
    const video = json.streams?.find((stream) => stream.codec_type === "video");
    if (!video) throw new AppError("E_UNSUPPORTED", "file has no video stream");
    assertSupportedCodec(video.codec_name ?? "");
    let countedFrames: number | null = null;
    if (!video.nb_frames) {
      const counted = await runBinary(binaries.ffprobe, {
        args: [...baseArgs, "-count_packets"],
        timeoutMs: 900_000,
      });
      json = JSON.parse(counted.stdout) as ProbeJson;
      const countedVideo = json.streams?.find((stream) => stream.codec_type === "video");
      const rawPackets = (countedVideo as { nb_read_packets?: string; nb_read_frames?: string } | undefined)?.nb_read_packets ?? countedVideo?.nb_read_frames;
      if (rawPackets) countedFrames = Number(rawPackets);
    }
    return parseProbe(json, { countedFrames }) satisfies ClipProbe;
  });

  methods.set("media:thumbnail", async (params) => {
    const init = requireInit(getInit);
    const { input, output, timeSec } = params as { input: string; output: string; timeSec: number };
    const binaries = resolveBinaries(init.paths.binDir);
    await runBinary(binaries.ffmpeg, {
      args: [
        "-y",
        "-nostdin",
        "-hide_banner",
        "-ss",
        String(timeSec),
        "-i",
        input,
        "-frames:v",
        "1",
        "-vf",
        "scale=320:-2",
        "-q:v",
        "4",
        output,
      ],
      timeoutMs: 60_000,
    });
    return { output };
  });

  methods.set("media:proxy", async (params, signal, requestId) => {
    const init = requireInit(getInit);
    const { id, input, clipId, fpsNum, fpsDen, longEdge = 1920 } = params as {
      id: string;
      input: string;
      clipId: string;
      fpsNum: number;
      fpsDen: number;
      longEdge?: number;
    };
    const binaries = resolveBinaries(init.paths.binDir);
    const capabilities = await probeCapabilities(binaries, init.paths.cache);
    const target = join(init.paths.cache, "proxies", `${clipId}.mp4`);
    const temp = `${target}.part.mp4`;
    const scale = `scale='if(gt(iw,ih),min(${longEdge},iw),-2)':'if(gt(iw,ih),-2,min(${longEdge},ih))'`;
    let lastError: unknown = null;

    for (const encoder of encoderChain(capabilities)) {
      try {
        await runBinary(binaries.ffmpeg, {
          signal,
          args: [
            "-y",
            "-nostdin",
            "-hide_banner",
            "-i",
            input,
            "-vf",
            `fps=${fpsNum}/${fpsDen},${scale},setsar=1,format=yuv420p`,
            "-c:v",
            encoder,
            ...qualityArgs(encoder),
            "-g",
            "1",
            "-keyint_min",
            "1",
            "-sc_threshold",
            "0",
            "-bf",
            "0",
            "-an",
            "-color_primaries",
            "bt709",
            "-color_trc",
            "bt709",
            "-colorspace",
            "bt709",
            "-movflags",
            "+faststart",
            "-progress",
            "pipe:1",
            "-nostats",
            temp,
          ],
          onProgress: progressBridge(id, requestId),
          timeoutMs: 3_600_000,
        });
        await rename(temp, target);
        let frameCount = 0;
        try {
          const probed = await runBinary(binaries.ffprobe, {
            args: ["-v", "error", "-print_format", "json", "-show_streams", "-i", target],
            timeoutMs: 30_000,
          });
          const pJson = JSON.parse(probed.stdout) as ProbeJson;
          const pVideo = pJson.streams?.find((stream) => stream.codec_type === "video");
          frameCount = Number(pVideo?.nb_frames ?? 0) || 0;
        } catch {
          frameCount = 0;
        }
        log.info("proxy encoded", { clipId, encoder, frameCount });
        return { output: target, encoder, frameCount };
      } catch (error) {
        await rm(temp, { force: true }).catch(() => undefined);
        lastError = error;
        if (error instanceof AppError && error.code === "E_CANCELED") throw error;
        log.warn("encoder failed, trying next", { encoder, reason: String(error) });
      }
    }
    throw lastError instanceof Error ? lastError : new AppError("E_ENCODER", "proxy encoding failed");
  });

  methods.set("media:frame", async (params, signal) => {
    const init = requireInit(getInit);
    const { input, frame, fpsNum, fpsDen, modelSize = 1024, sourceWidth, sourceHeight } = params as {
      input: string;
      frame: number;
      fpsNum: number;
      fpsDen: number;
      modelSize?: number;
      sourceWidth: number;
      sourceHeight: number;
    };
    const binaries = resolveBinaries(init.paths.binDir);
    const seek = Math.max(0, (frame * fpsDen) / fpsNum - 0.001);
    const box = letterboxRect(sourceWidth, sourceHeight, modelSize);
    const { buffer, stderrTail } = await runBinaryBuffer(
      binaries.ffmpeg,
      [
        "-nostdin",
        "-hide_banner",
        "-ss",
        seek.toFixed(6),
        "-i",
        input,
        "-frames:v",
        "1",
        "-vf",
        `scale=${box.width}:${box.height}:flags=lanczos,pad=${modelSize}:${modelSize}:${box.x}:${box.y}:black`,
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "pipe:1",
      ],
      signal,
    );
    if (buffer.length !== modelSize * modelSize * 3) {
      throw new AppError("E_ENCODER", `frame size mismatch ${buffer.length} (${stderrTail})`);
    }
    return { data: buffer, width: modelSize, height: modelSize, box };
  });

  methods.set("media:frameWrite", async (params) => {
    const { output, data } = params as { output: string; data: Uint8Array };
    await writeFile(output, Buffer.from(data));
    return { output };
  });

  methods.set("media:conformCheck", async (params) => {
    const { fpsNum, fpsDen } = params as { fpsNum: number; fpsDen: number };
    return conformRate({ num: fpsNum, den: fpsDen });
  });
}
