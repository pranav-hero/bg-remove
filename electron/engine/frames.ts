import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { AppError } from "../../shared/app-error";
import type { Rational } from "../../shared/clip";
import { letterboxRect } from "../../shared/geometry";

export interface PooledFrame {
  index: number;
  data: Buffer;
  width: number;
  height: number;
  stride: number;
  release: () => void;
}

export class FramePool {
  private free: Buffer[] = [];
  private allocated = 0;

  constructor(
    readonly frameBytes: number,
    readonly capacity = 8,
  ) {}

  acquire(): Buffer {
    const reusable = this.free.pop();
    if (reusable) return reusable;
    this.allocated += 1;
    return Buffer.allocUnsafe(this.frameBytes);
  }

  release(buffer: Buffer): void {
    if (buffer.length !== this.frameBytes) return;
    if (this.free.length >= this.capacity) return;
    this.free.push(buffer);
  }

  stats(): { allocated: number; free: number } {
    return { allocated: this.allocated, free: this.free.length };
  }
}

function killProcessTree(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

interface DecoderOptions {
  ffmpeg: string;
  args: string[];
  firstIndex: number;
  count: number;
  frameBytes: number;
  width: number;
  height: number;
  stride: number;
  pool: FramePool;
  signal?: AbortSignal;
}

async function* decode(options: DecoderOptions): AsyncGenerator<PooledFrame> {
  const child = spawn(options.ffmpeg, options.args, {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    detached: process.platform !== "win32",
  });
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
    if (stderr.length > 20_000) stderr = stderr.slice(-10_000);
  });

  let aborted = false;
  const abort = () => {
    aborted = true;
    killProcessTree(child);
  };
  options.signal?.addEventListener("abort", abort, { once: true });

  const exited = new Promise<number | null>((resolve) => child.once("close", (code) => resolve(code)));
  const failed = new Promise<Error>((resolve) => child.once("error", (error) => resolve(error)));
  let delivered = 0;
  let currentBuf: Buffer | null = null;
  let filled = 0;
  let completedLoop = false;
  let earlyBreak = false;

  try {
    for await (const rawChunk of child.stdout ?? []) {
      if (aborted) break;
      const chunk = rawChunk as Buffer;
      let offset = 0;
      while (offset < chunk.length && delivered < options.count) {
        if (!currentBuf) {
          currentBuf = options.pool.acquire();
          filled = 0;
        }
        const need = options.frameBytes - filled;
        const copyLen = Math.min(need, chunk.length - offset);
        chunk.copy(currentBuf, filled, offset, offset + copyLen);
        filled += copyLen;
        offset += copyLen;
        if (filled === options.frameBytes) {
          const frameData = currentBuf;
          currentBuf = null;
          filled = 0;
          const index = options.firstIndex + delivered;
          delivered += 1;
          yield {
            index,
            data: frameData,
            width: options.width,
            height: options.height,
            stride: options.stride,
            release: () => options.pool.release(frameData),
          };
        }
      }
      if (delivered >= options.count) break;
    }
    completedLoop = true;
  } finally {
    if (currentBuf) {
      options.pool.release(currentBuf);
      currentBuf = null;
    }
    options.signal?.removeEventListener("abort", abort);
    if (!aborted && !completedLoop) earlyBreak = true;
    if (child.exitCode === null && child.signalCode === null && (aborted || earlyBreak)) {
      killProcessTree(child);
    }
  }

  const spawnError = await Promise.race([failed, Promise.resolve(null)]);
  if (spawnError) throw new AppError("E_IO", spawnError.message, false);
  const code = await exited;
  if (aborted) throw new AppError("E_CANCELED", "frame stream canceled", false);
  if (earlyBreak) return;
  if (code !== 0) {
    throw new AppError("E_ENCODER", `frame stream failed with ${code}: ${stderr.split("\n").slice(-3).join(" ")}`, false);
  }
  if (delivered !== options.count) {
    throw new AppError(
      "E_ENGINE",
      `frame stream integrity failure: delivered ${delivered} of ${options.count} frames`,
      false,
    );
  }
}

export interface ModelFrameStreamOptions {
  ffmpeg: string;
  input: string;
  start: number;
  end: number;
  fps: Rational;
  modelSize: number;
  sourceWidth: number;
  sourceHeight: number;
  signal?: AbortSignal;
  pool?: FramePool;
}

function rangeFilter(start: number, end: number, fps: Rational, offsetSec = 0): string {
  const lower = offsetSec + start / (fps.num / fps.den) - 0.00001;
  const upper = offsetSec + (end + 1) / (fps.num / fps.den) - 0.0001;
  return `select='gte(t,${lower.toFixed(6)})*lt(t,${upper.toFixed(6)})'`;
}

function seekMargin(start: number, fps: Rational): string {
  return Math.max(0, start / (fps.num / fps.den) - 0.5).toFixed(6);
}

function modelArgs(options: ModelFrameStreamOptions): string[] {
  const box = letterboxRect(options.sourceWidth, options.sourceHeight, options.modelSize);
  const count = options.end - options.start + 1;
  return [
    "-nostdin",
    "-hide_banner",
    "-ss",
    seekMargin(options.start, options.fps),
    "-copyts",
    "-i",
    options.input,
    "-frames:v",
    String(count),
    "-vf",
    `${rangeFilter(options.start, options.end, options.fps)},scale=${box.width}:${box.height}:flags=lanczos,pad=${options.modelSize}:${options.modelSize}:${box.x}:${box.y}:black`,
    "-fps_mode",
    "passthrough",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "pipe:1",
  ];
}

export async function* streamFrames(options: ModelFrameStreamOptions): AsyncGenerator<PooledFrame> {
  const frameBytes = options.modelSize * options.modelSize * 3;
  const pool = options.pool ?? new FramePool(frameBytes);
  yield* decode({
    ffmpeg: options.ffmpeg,
    args: modelArgs(options),
    firstIndex: options.start,
    count: options.end - options.start + 1,
    frameBytes,
    width: options.modelSize,
    height: options.modelSize,
    stride: options.modelSize * 3,
    pool,
    signal: options.signal,
  });
}

export async function* streamFramesReverse(options: ModelFrameStreamOptions & { chunkSize?: number }): AsyncGenerator<PooledFrame> {
  const frameBytes = options.modelSize * options.modelSize * 3;
  const chunkSize = Math.max(1, options.chunkSize ?? 24);
  const pool = options.pool ?? new FramePool(frameBytes, chunkSize + 4);
  for (let chunkEnd = options.end; chunkEnd >= options.start; chunkEnd -= chunkSize) {
    const chunkStart = Math.max(options.start, chunkEnd - chunkSize + 1);
    const frames: PooledFrame[] = [];
    for await (const frame of streamFrames({ ...options, start: chunkStart, end: chunkEnd, pool })) {
      frames.push(frame);
    }
    for (let index = frames.length - 1; index >= 0; index -= 1) {
      const frame = frames[index];
      if (frame) yield frame;
    }
  }
}

export interface FullResFrameStreamOptions {
  ffmpeg: string;
  input: string;
  start: number;
  end: number;
  fps: Rational;
  width: number;
  height: number;
  bitDepth: number;
  startTimeSec?: number;
  signal?: AbortSignal;
  pool?: FramePool;
}

export async function* streamFullResFrames(options: FullResFrameStreamOptions): AsyncGenerator<PooledFrame> {
  const channels = 3;
  const bytesPerSample = options.bitDepth > 8 ? 2 : 1;
  const frameBytes = options.width * options.height * channels * bytesPerSample;
  const pool = options.pool ?? new FramePool(frameBytes, 4);
  const count = options.end - options.start + 1;
  const inputArgs =
    options.start > 0
      ? ["-ss", seekMargin(options.start, options.fps), "-copyts", "-i", options.input]
      : ["-i", options.input];
  const vf =
    options.start > 0
      ? `fps=${options.fps.num}/${options.fps.den},${rangeFilter(options.start, options.end, options.fps, options.startTimeSec ?? 0)},scale=${options.width}:${options.height}:flags=bicubic`
      : `fps=${options.fps.num}/${options.fps.den},scale=${options.width}:${options.height}:flags=bicubic`;
  yield* decode({
    ffmpeg: options.ffmpeg,
    args: [
      "-nostdin",
      "-hide_banner",
      ...inputArgs,
      "-frames:v",
      String(count),
      "-vf",
      vf,
      "-fps_mode",
      "passthrough",
      "-f",
      "rawvideo",
      "-pix_fmt",
      bytesPerSample === 2 ? "rgb48le" : "rgb24",
      "pipe:1",
    ],
    firstIndex: options.start,
    count,
    frameBytes,
    width: options.width,
    height: options.height,
    stride: options.width * channels * bytesPerSample,
    pool,
    signal: options.signal,
  });
}
