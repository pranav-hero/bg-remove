import type { AudioStreamInfo, ClipProbe, Rational } from "./clip";
import { conformRate, simplify } from "./frame-math";

export interface ProbeStream {
  index?: number;
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  coded_width?: number;
  coded_height?: number;
  sample_aspect_ratio?: string;
  pix_fmt?: string;
  bits_per_raw_sample?: string;
  color_range?: string;
  color_primaries?: string;
  color_transfer?: string;
  color_space?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  nb_frames?: string;
  nb_read_frames?: string;
  duration?: string;
  start_time?: string;
  field_order?: string;
  channels?: number;
  sample_rate?: string;
  bit_rate?: string;
  tags?: Record<string, string>;
  side_data_list?: Array<{ rotation?: number; side_data_type?: string }>;
}

export interface ProbeJson {
  streams?: ProbeStream[];
  format?: {
    format_name?: string;
    duration?: string;
    start_time?: string;
    tags?: Record<string, string>;
  };
}

const alphaFormats = ["yuva420p", "yuva444p", "rgba", "bgra", "argb", "abgr", "gbrap", "ya8", "ya16le"];

function parseRational(value: string | undefined): Rational | null {
  if (!value) return null;
  const [numText, denText] = value.split("/");
  const num = Number(numText);
  const den = Number(denText ?? "1");
  if (!Number.isFinite(num) || !Number.isFinite(den) || num <= 0 || den <= 0) return null;
  return simplify({ num, den });
}

function parseSar(value: string | undefined): Rational {
  if (!value || value === "0:1") return { num: 1, den: 1 };
  const [num, den] = value.split(":").map(Number);
  if (!num || !den) return { num: 1, den: 1 };
  return simplify({ num, den });
}

function bitDepthOf(pixFmt: string, raw?: string): number {
  const match = pixFmt.match(/(\d{2})(le|be)?$/);
  if (match?.[1]) {
    const depth = Number(match[1]);
    if ([9, 10, 12, 14, 16].includes(depth)) return depth;
  }
  if (raw && Number(raw) > 0) return Number(raw);
  if (match?.[1]) {
    const depth = Number(match[1]);
    if ([9, 10, 12, 14, 16].includes(depth)) return depth;
    if (depth === 9) return 9;
  }
  return 8;
}

function rotationOf(stream: ProbeStream): 0 | 90 | 180 | 270 {
  const tagged = Number(stream.tags?.rotate ?? "0");
  const side = stream.side_data_list?.find((entry) => typeof entry.rotation === "number")?.rotation ?? 0;
  const value = Math.round(tagged || side);
  const normalized = ((value % 360) + 360) % 360;
  if (normalized === 90 || normalized === 180 || normalized === 270) return normalized;
  return 0;
}

export interface ProbeOptions {
  countedFrames?: number | null;
  fallbackDuration?: number;
}

export function parseProbe(json: ProbeJson, options: ProbeOptions = {}): ClipProbe {
  const streams = json.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === "video");
  if (!video) throw new Error("no video stream");
  const audioStreams = streams.filter((stream) => stream.codec_type === "audio");

  const rotation = rotationOf(video);
  const codedWidth = video.width ?? 0;
  const codedHeight = video.height ?? 0;
  const swaps = rotation === 90 || rotation === 270;
  const width = swaps ? codedHeight : codedWidth;
  const height = swaps ? codedWidth : codedHeight;

  const fps = parseRational(video.r_frame_rate) ?? parseRational(video.avg_frame_rate) ?? { num: 25, den: 1 };
  const average = parseRational(video.avg_frame_rate);
  const vfr = average !== null && Math.abs(average.num / average.den - fps.num / fps.den) > 0.01 * (fps.num / fps.den);

  const duration = Number(video.duration ?? json.format?.duration ?? options.fallbackDuration ?? 0);
  const nbFrames = Number(video.nb_frames ?? "");
  const counted = options.countedFrames ?? (video.nb_read_frames ? Number(video.nb_read_frames) : null);
  const conformed = conformRate(fps);
  const conformedDurationFrames = duration > 0 ? Math.max(1, Math.round((duration * conformed.fps.num) / conformed.fps.den)) : 0;
  const rawFrameCount = Number.isFinite(nbFrames) && nbFrames > 0 ? nbFrames : (counted ?? conformedDurationFrames);
  const frameCount = vfr && conformedDurationFrames > 0 ? conformedDurationFrames : rawFrameCount;
  const exact = (Number.isFinite(nbFrames) && nbFrames > 0) || counted !== null;

  const audio: AudioStreamInfo[] = audioStreams.map((stream, index) => ({
    index: stream.index ?? index,
    codec: stream.codec_name ?? "unknown",
    channels: stream.channels ?? 0,
    sampleRate: Number(stream.sample_rate ?? 0),
    bitrate: stream.bit_rate ? Number(stream.bit_rate) : null,
    language: stream.tags?.language ?? null,
  }));

  const pixFmt = video.pix_fmt ?? "yuv420p";
  const cleanColorTag = (value: string | undefined): string | null => {
    if (!value) return null;
    const trimmed = value.trim().toLowerCase();
    if (!trimmed || trimmed === "unknown" || trimmed === "unspecified" || trimmed === "reserved") return null;
    return value.trim();
  };
  const transfer = cleanColorTag(video.color_transfer);

  return {
    width,
    height,
    codedWidth,
    codedHeight,
    sar: parseSar(video.sample_aspect_ratio),
    rotation,
    fps: conformed.fps,
    frameCount,
    frameCountExact: exact,
    durationSec: Number.isFinite(duration) ? duration : 0,
    startTimeSec: Number(video.start_time ?? json.format?.start_time ?? 0) || 0,
    timecode: json.format?.tags?.timecode ?? video.tags?.timecode ?? null,
    pixFmt,
    bitDepth: bitDepthOf(pixFmt, video.bits_per_raw_sample),
    colorRange: video.color_range === "pc" ? "pc" : video.color_range === "tv" ? "tv" : "unknown",
    colorPrimaries: cleanColorTag(video.color_primaries),
    colorTransfer: transfer,
    colorMatrix: cleanColorTag(video.color_space),
    hdr: transfer === "smpte2084" || transfer === "arib-std-b67",
    hasAlpha: alphaFormats.some((format) => pixFmt.startsWith(format)) || Boolean(video.tags?.["alpha_mode"]),
    audio,
    container: json.format?.format_name ?? "",
    videoCodec: video.codec_name ?? "unknown",
    vfr,
    interlaced: Boolean(video.field_order && video.field_order !== "progressive" && video.field_order !== "unknown"),
    rotationApplied: rotation !== 0,
  };
}

const supportedCodecs = new Set([
  "h264",
  "hevc",
  "prores",
  "dnxhd",
  "mjpeg",
  "png",
  "tiff",
  "exr",
  "vpx",
  "vp8",
  "vp9",
  "av1",
  "qtrle",
  "ffv1",
  "rawvideo",
  "dvvideo",
  "mpeg2video",
  "mpeg4",
  "wmv3",
  "vc1",
  "h263",
  "theora",
  "huffyuv",
  "utvideo",
  "cfhd",
  "cineform",
]);

export function assertSupportedCodec(codec: string): void {
  if (!supportedCodecs.has(codec)) {
    throw new Error(`unsupported video codec: ${codec}`);
  }
}

export function conformPlan(probe: ClipProbe): { fps: Rational; note: string | null } {
  if (probe.interlaced) {
    return { fps: probe.fps, note: "interlaced source treated as progressive" };
  }
  if (probe.vfr) {
    return { fps: probe.fps, note: `variable frame rate conformed to ${probe.fps.num / probe.fps.den}` };
  }
  return { fps: probe.fps, note: null };
}
