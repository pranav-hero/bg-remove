import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, rm, statfs } from "node:fs/promises";
import { setPriority, constants as osConstants } from "node:os";
import { basename, dirname, join } from "node:path";
import { AppError } from "../../shared/app-error";
import type { Rational } from "../../shared/clip";
import { runBinary, runBinaryBuffer } from "./ffmpeg";

export interface ProresEncodeOptions {
  ffmpeg: string;
  outputPath: string;
  width: number;
  height: number;
  fps: Rational;
  frameCount: number;
  bitDepth: number;
  profile?: "4444" | "4444xq";
  timecode?: string | null;
  colorPrimaries?: string | null;
  colorTransfer?: string | null;
  colorMatrix?: string | null;
  threads?: number;
  lowPriority?: boolean;
  signal?: AbortSignal;
}

export interface ProresSession {
  writeFrame(frame: Buffer): Promise<void>;
  finish(): Promise<void>;
  abort(): Promise<void>;
  readonly tempPath: string;
  readonly outputPath: string;
}

export interface ProresVerifyResult {
  frameCount: number;
  width: number;
  height: number;
  pixFmt: string;
  hasAlpha: boolean;
  timecode: string | null;
  sampledAlpha: Array<{ frame: number; min: number; max: number }>;
}

export function estimateProresBytes(width: number, height: number, frameCount: number, profile: "4444" | "4444xq" = "4444"): number {
  const bytesPerPixel = profile === "4444xq" ? 2.2 : 1.5;
  return Math.max(1024 * 1024, Math.ceil(width * height * bytesPerPixel * Math.max(1, frameCount)));
}

export async function checkDiskSpace(targetPath: string, requiredBytes: number): Promise<void> {
  const dir = dirname(targetPath);
  await mkdir(dir, { recursive: true });
  const stats = await statfs(dir);
  const available = Number(stats.bavail) * Number(stats.bsize);
  if (available < requiredBytes) {
    throw new AppError("E_IO", `insufficient disk space: need ${requiredBytes} bytes, have ${available}`, false);
  }
}

function validColorTag(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || trimmed === "unknown" || trimmed === "unspecified" || trimmed === "reserved") return null;
  return value.trim();
}

function buildProresArgs(options: ProresEncodeOptions, tempPath: string): string[] {
  const inputFmt = options.bitDepth > 8 ? "rgba64le" : "rgba";
  const rate = `${options.fps.num}/${options.fps.den}`;
  const profileValue = options.profile === "4444xq" ? "5" : "4";
  const args = [
    "-y",
    "-nostdin",
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "rawvideo",
    "-pix_fmt",
    inputFmt,
    "-s",
    `${options.width}x${options.height}`,
    "-framerate",
    rate,
    "-i",
    "pipe:0",
    "-c:v",
    "prores_ks",
    "-profile:v",
    profileValue,
    "-alpha_bits",
    "16",
    "-pix_fmt",
    "yuva444p10le",
    "-r",
    rate,
  ];
  if (options.threads && options.threads > 0) args.push("-threads", String(options.threads));
  if (options.timecode) args.push("-timecode", options.timecode);
  const primaries = validColorTag(options.colorPrimaries);
  const transfer = validColorTag(options.colorTransfer);
  const matrix = validColorTag(options.colorMatrix);
  if (primaries) args.push("-color_primaries", primaries);
  if (transfer) args.push("-color_trc", transfer);
  if (matrix) args.push("-colorspace", matrix);
  args.push("-f", "mov", tempPath);
  return args;
}

function killChild(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === "win32") {
    try {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } catch {}
    try {
      child.kill("SIGKILL");
    } catch {}
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {}
  }
}

export async function createProresSession(options: ProresEncodeOptions): Promise<ProresSession> {
  const required = estimateProresBytes(options.width, options.height, options.frameCount, options.profile);
  await checkDiskSpace(options.outputPath, required);
  const dir = dirname(options.outputPath);
  const tempPath = join(dir, `.${basename(options.outputPath)}.part-${randomUUID()}.mov`);
  const args = buildProresArgs(options, tempPath);
  const child = spawn(options.ffmpeg, args, {
    stdio: ["pipe", "ignore", "pipe"],
    windowsHide: true,
    detached: process.platform !== "win32",
  });

  if (options.lowPriority && child.pid) {
    try {
      setPriority(child.pid, osConstants.priority.PRIORITY_LOW);
    } catch {}
  }

  let stderr = "";
  let closed = false;
  let exitCode: number | null = null;
  let canceled = Boolean(options.signal?.aborted);
  let spawnError: Error | null = null;

  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
    if (stderr.length > 64_000) stderr = stderr.slice(-32_000);
  });

  const closePromise = new Promise<number | null>((resolve) => {
    child.on("error", (error) => {
      spawnError = error;
      closed = true;
      resolve(null);
    });
    child.on("close", (code) => {
      closed = true;
      exitCode = code;
      resolve(code);
    });
  });

  const onAbort = () => {
    canceled = true;
    killChild(child);
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  if (canceled) killChild(child);

  const expectedFrameBytes = options.width * options.height * (options.bitDepth > 8 ? 8 : 4);
  const tail = () => stderr.trim().split("\n").slice(-4).join(" ");

  const cleanupTemp = async () => {
    if (existsSync(tempPath)) await rm(tempPath, { force: true }).catch(() => undefined);
  };

  const writeFrame = async (frame: Buffer): Promise<void> => {
    if (canceled) throw new AppError("E_CANCELED", "encode canceled", false);
    if (spawnError) throw new AppError("E_IO", spawnError.message, false);
    if (closed) throw new AppError("E_ENCODER", `ffmpeg exited early (${exitCode}): ${tail()}`, false);
    if (frame.byteLength !== expectedFrameBytes) {
      throw new AppError("E_VALIDATION", `expected ${expectedFrameBytes} bytes per frame, got ${frame.byteLength}`, false);
    }
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        cleanupListeners();
        reject(canceled ? new AppError("E_CANCELED", "encode canceled", false) : new AppError("E_ENCODER", `${error.message}: ${tail()}`, false));
      };
      const onClose = () => {
        cleanupListeners();
        reject(canceled ? new AppError("E_CANCELED", "encode canceled", false) : new AppError("E_ENCODER", `ffmpeg exited early (${exitCode}): ${tail()}`, false));
      };
      const onDrain = () => {
        cleanupListeners();
        resolve();
      };
      const cleanupListeners = () => {
        child.stdin.removeListener("error", onError);
        child.stdin.removeListener("drain", onDrain);
        child.removeListener("close", onClose);
      };
      child.stdin.once("error", onError);
      child.once("close", onClose);
      const ok = child.stdin.write(frame);
      if (ok) {
        cleanupListeners();
        resolve();
      } else {
        child.stdin.once("drain", onDrain);
      }
    });
  };

  const finish = async (): Promise<void> => {
    try {
      if (canceled) throw new AppError("E_CANCELED", "encode canceled", false);
      if (!closed && !child.stdin.writableEnded) child.stdin.end();
      const code = await closePromise;
      if (canceled) throw new AppError("E_CANCELED", "encode canceled", false);
      if (spawnError) throw new AppError("E_IO", spawnError.message, false);
      if (code !== 0) throw new AppError("E_ENCODER", `ffmpeg exited with ${code}: ${tail()}`, false);
      await rename(tempPath, options.outputPath);
    } catch (error) {
      await cleanupTemp();
      throw error;
    } finally {
      options.signal?.removeEventListener("abort", onAbort);
    }
  };

  const abort = async (): Promise<void> => {
    canceled = true;
    killChild(child);
    await closePromise;
    await cleanupTemp();
    options.signal?.removeEventListener("abort", onAbort);
  };

  return { writeFrame, finish, abort, tempPath, outputPath: options.outputPath };
}

function parseRate(raw: string | undefined): { num: number; den: number } {
  if (!raw) return { num: 24, den: 1 };
  const [n, d] = raw.split("/").map(Number);
  if (!n || !d || !Number.isFinite(n) || !Number.isFinite(d)) return { num: 24, den: 1 };
  return { num: n, den: d };
}

export async function verifyProresOutput(
  binaries: { ffmpeg: string; ffprobe: string },
  outputPath: string,
  expected: { frameCount: number; width: number; height: number; timecode?: string | null },
): Promise<ProresVerifyResult> {
  type ProbeOut = {
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      pix_fmt?: string;
      r_frame_rate?: string;
      nb_read_frames?: string;
      nb_frames?: string;
      tags?: Record<string, string>;
    }>;
    format?: { tags?: Record<string, string> };
  };
  let probe = await runBinary(binaries.ffprobe, {
    args: ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", outputPath],
    timeoutMs: 30_000,
  });
  let parsed = JSON.parse(probe.stdout) as ProbeOut;
  let video = parsed.streams?.find((stream) => stream.codec_type === "video");
  if (!video) throw new AppError("E_ENCODER", "output missing video stream", false);
  let frameCount = Number(video.nb_frames ?? 0);
  if (!Number.isFinite(frameCount) || frameCount <= 0) {
    probe = await runBinary(binaries.ffprobe, {
      args: ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", "-count_frames", outputPath],
      timeoutMs: 120_000,
    });
    parsed = JSON.parse(probe.stdout) as ProbeOut;
    video = parsed.streams?.find((stream) => stream.codec_type === "video");
    if (!video) throw new AppError("E_ENCODER", "output missing video stream", false);
    frameCount = Number(video.nb_read_frames ?? video.nb_frames ?? 0);
  }
  const width = Number(video.width ?? 0);
  const height = Number(video.height ?? 0);
  const pixFmt = video.pix_fmt ?? "";
  const hasAlpha = pixFmt.includes("a");
  const timecode = video.tags?.timecode ?? parsed.format?.tags?.timecode ?? null;
  const rate = parseRate(video.r_frame_rate);

  if (frameCount !== expected.frameCount) {
    throw new AppError("E_ENCODER", `frame count ${frameCount} != expected ${expected.frameCount}`, false);
  }
  if (width !== expected.width || height !== expected.height) {
    throw new AppError("E_ENCODER", `dimensions ${width}x${height} != expected ${expected.width}x${expected.height}`, false);
  }
  if (!hasAlpha) throw new AppError("E_ENCODER", `missing alpha in pix_fmt ${pixFmt}`, false);
  if (expected.timecode && timecode !== expected.timecode) {
    throw new AppError("E_ENCODER", `timecode ${timecode} != expected ${expected.timecode}`, false);
  }

  const indices = [...new Set([0, Math.floor(frameCount / 2), Math.max(0, frameCount - 1)])];
  const sampledAlpha: Array<{ frame: number; min: number; max: number }> = [];
  for (const index of indices) {
    const seekSec = Math.max(0, (index * rate.den) / rate.num - 0.0005);
    const args =
      index === 0
        ? ["-v", "error", "-i", outputPath, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"]
        : ["-v", "error", "-ss", seekSec.toFixed(6), "-i", outputPath, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"];
    let { buffer } = await runBinaryBuffer(binaries.ffmpeg, args);
    if (buffer.length === 0) {
      ({ buffer } = await runBinaryBuffer(binaries.ffmpeg, [
        "-v",
        "error",
        "-i",
        outputPath,
        "-vf",
        `select=eq(n\\,${index})`,
        "-frames:v",
        "1",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "pipe:1",
      ]));
    }
    let min = 255;
    let max = 0;
    for (let offset = 3; offset < buffer.length; offset += 4) {
      const value = buffer[offset] ?? 0;
      if (value < min) min = value;
      if (value > max) max = value;
    }
    sampledAlpha.push({ frame: index, min, max });
  }

  return { frameCount, width, height, pixFmt, hasAlpha, timecode, sampledAlpha };
}
