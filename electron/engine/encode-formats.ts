import { randomUUID } from "node:crypto";
import { mkdir, readdir } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { AppError } from "../../shared/app-error";
import type { Rational } from "../../shared/clip";
import type { Capabilities } from "./ffmpeg";
import { runBinary, runBinaryBuffer } from "./ffmpeg";
import { createPipeSession } from "./encode-pipe";
import type { PipeSession } from "./encode-pipe";
import { checkDiskSpace } from "./encode-prores";

export type SequenceFormat = "png16" | "tiff16" | "exr16" | "matte-png16" | "matte-tiff16";
export type CompositeFormat = "prores422hq" | "h264" | "h265";
export type QualityPreset = "fast" | "balanced" | "best";

export interface SequenceEncodeOptions {
  ffmpeg: string;
  capabilities?: Capabilities;
  outputDir: string;
  prefix: string;
  format: SequenceFormat;
  width: number;
  height: number;
  fps: Rational;
  frameCount: number;
  startNumber?: number;
  digits?: number;
  threads?: number;
  lowPriority?: boolean;
  signal?: AbortSignal;
}

export interface MatteVideoOptions {
  ffmpeg: string;
  outputPath: string;
  width: number;
  height: number;
  fps: Rational;
  frameCount: number;
  bitDepth: number;
  timecode?: string | null;
  threads?: number;
  lowPriority?: boolean;
  signal?: AbortSignal;
}

export interface CompositeEncodeOptions {
  ffmpeg: string;
  capabilities: Capabilities;
  outputPath: string;
  format: CompositeFormat;
  preset: QualityPreset;
  width: number;
  height: number;
  fps: Rational;
  frameCount: number;
  bitDepth: number;
  timecode?: string | null;
  colorPrimaries?: string | null;
  colorTransfer?: string | null;
  colorMatrix?: string | null;
  threads?: number;
  lowPriority?: boolean;
  signal?: AbortSignal;
}

function sequenceSpec(format: SequenceFormat, capabilities?: Capabilities): {
  ext: string;
  inputFmt: string;
  codec: string;
  outputFmt: string;
  extra: string[];
} {
  if (format === "exr16") {
    if (capabilities && !capabilities.exr) {
      throw new AppError("E_UNSUPPORTED", "EXR encoder is not available in bundled ffmpeg", false);
    }
    return { ext: "exr", inputFmt: "rgba64le", codec: "exr", outputFmt: "gbrapf32le", extra: ["-format", "half"] };
  }
  if (format === "matte-png16") {
    return { ext: "png", inputFmt: "gray16le", codec: "png", outputFmt: "gray16be", extra: [] };
  }
  if (format === "matte-tiff16") {
    return { ext: "tif", inputFmt: "gray16le", codec: "tiff", outputFmt: "gray16le", extra: ["-compression_algo", "lzw"] };
  }
  if (format === "tiff16") {
    return { ext: "tif", inputFmt: "rgba64le", codec: "tiff", outputFmt: "rgba64le", extra: ["-compression_algo", "lzw"] };
  }
  return { ext: "png", inputFmt: "rgba64le", codec: "png", outputFmt: "rgba64be", extra: [] };
}

export async function createSequenceSession(options: SequenceEncodeOptions): Promise<PipeSession & { pattern: string }> {
  const spec = sequenceSpec(options.format, options.capabilities);
  const digits = options.digits ?? 6;
  const start = options.startNumber ?? 0;
  const bytesPerPixel = spec.inputFmt === "gray16le" ? 2 : 8;
  const frameBytes = options.width * options.height * bytesPerPixel;
  await checkDiskSpace(join(options.outputDir, "probe"), Math.max(1024 * 1024, frameBytes * options.frameCount));
  await mkdir(options.outputDir, { recursive: true });
  const pattern = join(options.outputDir, `${options.prefix}_%0${digits}d.${spec.ext}`);
  const rate = `${options.fps.num}/${options.fps.den}`;
  const args = [
    "-y",
    "-nostdin",
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "rawvideo",
    "-pix_fmt",
    spec.inputFmt,
    "-s",
    `${options.width}x${options.height}`,
    "-framerate",
    rate,
    "-i",
    "pipe:0",
    "-c:v",
    spec.codec,
    "-pix_fmt",
    spec.outputFmt,
    ...spec.extra,
    "-start_number",
    String(start),
  ];
  if (options.threads && options.threads > 0) args.push("-threads", String(options.threads));
  args.push(pattern);
  const session = createPipeSession({
    ffmpeg: options.ffmpeg,
    args,
    frameBytes,
    tempPath: options.outputDir,
    outputPath: options.outputDir,
    lowPriority: options.lowPriority,
    signal: options.signal,
  });
  return { ...session, pattern };
}

export async function createMatteVideoSession(options: MatteVideoOptions): Promise<PipeSession> {
  const inputFmt = options.bitDepth > 8 ? "gray16le" : "gray";
  const frameBytes = options.width * options.height * (options.bitDepth > 8 ? 2 : 1);
  await checkDiskSpace(options.outputPath, Math.max(1024 * 1024, options.width * options.height * options.frameCount));
  const tempPath = join(dirname(options.outputPath), `.${basename(options.outputPath)}.part-${randomUUID()}.mov`);
  const rate = `${options.fps.num}/${options.fps.den}`;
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
    "-vf",
    "format=yuva444p10le",
    "-c:v",
    "prores_ks",
    "-profile:v",
    "4",
    "-alpha_bits",
    "16",
    "-color_range",
    "pc",
    "-r",
    rate,
  ];
  if (options.threads && options.threads > 0) args.push("-threads", String(options.threads));
  if (options.timecode) args.push("-timecode", options.timecode);
  args.push("-f", "mov", tempPath);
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

function selectCompositeEncoder(format: CompositeFormat, capabilities: Capabilities, preset: QualityPreset): {
  codec: string;
  pixFmt: string;
  container: string;
  qualityArgs: string[];
} {
  if (format === "prores422hq") {
    return { codec: "prores_ks", pixFmt: "yuv422p10le", container: "mov", qualityArgs: ["-profile:v", "3"] };
  }
  if (format === "h265") {
    const codec = "libx265";
    const crf = preset === "best" ? "16" : preset === "fast" ? "24" : "20";
    const qArgs = codec === "libx265" ? ["-crf", crf, "-preset", preset === "fast" ? "fast" : "medium"] : [];
    return { codec, pixFmt: "yuv420p", container: "mp4", qualityArgs: qArgs };
  }
  const codec = capabilities.h264Software ? "libx264" : (capabilities.h264Hardware[0] ?? "libx264");
  const crf = preset === "best" ? "15" : preset === "fast" ? "23" : "18";
  const qArgs = codec === "libx264" ? ["-crf", crf, "-preset", preset === "fast" ? "fast" : "medium"] : [];
  return { codec, pixFmt: "yuv420p", container: "mp4", qualityArgs: qArgs };
}

function validColorTag(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || trimmed === "unknown" || trimmed === "unspecified" || trimmed === "reserved") return null;
  return value.trim();
}

export async function createCompositeSession(options: CompositeEncodeOptions): Promise<PipeSession> {
  const inputFmt = options.bitDepth > 8 ? "rgba64le" : "rgba";
  const frameBytes = options.width * options.height * (options.bitDepth > 8 ? 8 : 4);
  await checkDiskSpace(options.outputPath, Math.max(1024 * 1024, options.width * options.height * options.frameCount));
  const spec = selectCompositeEncoder(options.format, options.capabilities, options.preset);
  const ext = extname(options.outputPath) || `.${spec.container}`;
  const tempPath = join(dirname(options.outputPath), `.${basename(options.outputPath)}.part-${randomUUID()}${ext}`);
  const rate = `${options.fps.num}/${options.fps.den}`;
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
    spec.codec,
    "-pix_fmt",
    spec.pixFmt,
    ...spec.qualityArgs,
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
  if (spec.container === "mp4") args.push("-movflags", "+faststart");
  args.push("-f", spec.container, tempPath);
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

export async function verifySequenceOutput(
  binaries: { ffmpeg: string; ffprobe: string },
  outputDir: string,
  ext: string,
  expected: { frameCount: number; width: number; height: number },
): Promise<{ files: string[]; pixFmt: string; width: number; height: number; alphaSample: { min: number; max: number } }> {
  const files = (await readdir(outputDir)).filter((name) => name.endsWith(`.${ext}`)).sort();
  if (files.length !== expected.frameCount) {
    throw new AppError("E_ENCODER", `sequence count ${files.length} != expected ${expected.frameCount}`, false);
  }
  const first = join(outputDir, files[0]!);
  const probe = await runBinary(binaries.ffprobe, {
    args: ["-v", "error", "-print_format", "json", "-show_streams", first],
    timeoutMs: 30_000,
  });
  const parsed = JSON.parse(probe.stdout) as { streams?: Array<{ width?: number; height?: number; pix_fmt?: string }> };
  const video = parsed.streams?.[0];
  if (!video || video.width !== expected.width || video.height !== expected.height) {
    throw new AppError("E_ENCODER", `sequence dimensions mismatch`, false);
  }
  const isGray = (video.pix_fmt ?? "").startsWith("gray");
  const { buffer } = await runBinaryBuffer(binaries.ffmpeg, [
    "-v",
    "error",
    "-i",
    first,
    "-f",
    "rawvideo",
    "-pix_fmt",
    isGray ? "gray" : "rgba",
    "pipe:1",
  ]);
  let min = 255;
  let max = 0;
  const step = isGray ? 1 : 4;
  const start = isGray ? 0 : 3;
  for (let i = start; i < buffer.length; i += step) {
    const v = buffer[i] ?? 0;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { files, pixFmt: video.pix_fmt ?? "", width: video.width, height: video.height, alphaSample: { min, max } };
}
