export interface Rational {
  num: number;
  den: number;
}

export interface AudioStreamInfo {
  index: number;
  codec: string;
  channels: number;
  sampleRate: number;
  bitrate: number | null;
  language: string | null;
}

export interface ClipProbe {
  width: number;
  height: number;
  codedWidth: number;
  codedHeight: number;
  sar: Rational;
  rotation: 0 | 90 | 180 | 270;
  fps: Rational;
  frameCount: number;
  frameCountExact: boolean;
  durationSec: number;
  startTimeSec: number;
  timecode: string | null;
  pixFmt: string;
  bitDepth: number;
  colorRange: "tv" | "pc" | "unknown";
  colorPrimaries: string | null;
  colorTransfer: string | null;
  colorMatrix: string | null;
  hdr: boolean;
  hasAlpha: boolean;
  audio: AudioStreamInfo[];
  container: string;
  videoCodec: string;
  vfr: boolean;
  interlaced: boolean;
  rotationApplied: boolean;
}

export type ProxyState = "none" | "queued" | "running" | "ready" | "failed";

export type ClipStatus = "new" | "tracked" | "queued" | "rendering" | "done" | "failed";

export interface ClipRecord {
  id: string;
  path: string;
  name: string;
  size: number;
  mtime: number;
  fingerprint: string;
  probe: ClipProbe | null;
  proxyState: ProxyState;
  proxyPath: string | null;
  proxyError: string | null;
  thumbnailPath: string | null;
  status: ClipStatus;
  missing: boolean;
  created: string;
  updated: string;
}
