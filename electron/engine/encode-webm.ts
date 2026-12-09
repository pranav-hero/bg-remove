import os from "node:os";
import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { AppError } from "../../shared/app-error";
import type { Rational } from "../../shared/clip";
import { createPipeSession } from "./encode-pipe";
import type { PipeSession } from "./encode-pipe";
import { checkDiskSpace } from "./encode-prores";
import type { QualityPreset } from "./encode-formats";
import { runBinary, runBinaryBuffer } from "./ffmpeg";

export interface WebmEncodeOptions {
  ffmpeg: string;
  outputPath: string;
  preset: QualityPreset;
  width: number;
  height: number;
  fps: Rational;
  frameCount: number;
  bitDepth: number;
  threads?: number;
  lowPriority?: boolean;
  signal?: AbortSignal;
}

export async function createWebmSession(options: WebmEncodeOptions): Promise<PipeSession> {
  const inputFmt = options.bitDepth > 8 ? "rgba64le" : "rgba";
  const frameBytes = options.width * options.height * (options.bitDepth > 8 ? 8 : 4);
  await checkDiskSpace(options.outputPath, Math.max(1024 * 1024, options.width * options.height * options.frameCount));
  const tempPath = join(dirname(options.outputPath), `.${basename(options.outputPath)}.part-${randomUUID()}.webm`);
  const rate = `${options.fps.num}/${options.fps.den}`;
  const crf = options.preset === "best" ? "18" : options.preset === "fast" ? "30" : "24";
  const isHiRes = Math.max(options.width, options.height) >= 1920;
  const threads = options.threads && options.threads > 0 ? options.threads : Math.max(2, Math.min(16, os.cpus().length));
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
    "libvpx-vp9",
    "-pix_fmt",
    "yuva420p",
    "-crf",
    crf,
    "-b:v",
    "0",
    "-deadline",
    "good",
    "-cpu-used",
    isHiRes ? "5" : "4",
    "-row-mt",
    "1",
    "-tile-columns",
    isHiRes ? "2" : "1",
    "-tile-rows",
    isHiRes ? "1" : "0",
    "-threads",
    String(threads),
    "-auto-alt-ref",
    "0",
    "-r",
    rate,
  ];
  args.push("-f", "webm", tempPath);
  return createPipeSession({
    ffmpeg: options.ffmpeg,
    args,
    frameBytes,
    tempPath,
    outputPath: options.outputPath,
    lowPriority: options.lowPriority,
    signal: options.signal,
  });
}

export async function verifyWebmOutput(
  binaries: { ffmpeg: string; ffprobe: string },
  outputPath: string,
  expected: { frameCount: number; width: number; height: number },
): Promise<{ frameCount: number; width: number; height: number; alphaSample: { min: number; max: number } }> {
  type ProbeStream = {
    codec_type?: string;
    width?: number;
    height?: number;
    nb_frames?: string;
    nb_read_packets?: string;
  };
  const probe = await runBinary(binaries.ffprobe, {
    args: ["-v", "error", "-print_format", "json", "-show_streams", "-count_packets", outputPath],
    timeoutMs: 30_000,
  });
  const parsed = JSON.parse(probe.stdout) as { streams?: ProbeStream[] };
  const video = parsed.streams?.find((stream) => stream.codec_type === "video");
  if (!video) throw new AppError("E_ENCODER", "output missing video stream", false);
  const frameCount = Number(video.nb_frames ?? video.nb_read_packets ?? 0);
  const width = Number(video.width ?? 0);
  const height = Number(video.height ?? 0);
  if (frameCount !== expected.frameCount) {
    throw new AppError("E_ENCODER", `frame count ${frameCount} != expected ${expected.frameCount}`, false);
  }
  if (width !== expected.width || height !== expected.height) {
    throw new AppError("E_ENCODER", `dimensions ${width}x${height} != expected ${expected.width}x${expected.height}`, false);
  }
  const { buffer } = await runBinaryBuffer(binaries.ffmpeg, [
    "-v",
    "error",
    "-c:v",
    "libvpx-vp9",
    "-i",
    outputPath,
    "-frames:v",
    "1",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgba",
    "pipe:1",
  ]);
  let min = 255;
  let max = 0;
  for (let offset = 3; offset < buffer.length; offset += 4) {
    const v = buffer[offset] ?? 0;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { frameCount, width, height, alphaSample: { min, max } };
}
