import type React from "react";
import type { BackgroundSource } from "@shared/background";
import { BACKGROUND_PRESETS } from "@shared/background";
import type { OutputFormat } from "@shared/output-naming";

export const BACKDROP_PRESETS: Array<{ label: string; value: BackgroundSource }> = [
  { label: "Transparent", value: { kind: "transparent" } },
  { label: "Black", value: { kind: "solid", hex: BACKGROUND_PRESETS.black } },
  { label: "White", value: { kind: "solid", hex: BACKGROUND_PRESETS.white } },
  { label: "Green", value: { kind: "solid", hex: BACKGROUND_PRESETS.green } },
];

export const TRANSPARENT_FORMATS: Array<{ id: OutputFormat; label: string; note: string }> = [
  { id: "prores4444", label: "ProRes 4444", note: "Studio .mov with alpha for DaVinci Resolve and Premiere." },
  { id: "webm", label: "WebM Alpha", note: "Compact .webm with transparency for web and overlays." },
  { id: "png16", label: "PNG 16-bit", note: "Lossless RGBA frame sequence folder for VFX compositing." },
];

export const SOLID_FORMATS: Array<{ id: OutputFormat; label: string; note: string }> = [
  { id: "h264", label: "MP4 (H.264)", note: "Universal .mp4 playable everywhere with audio." },
  { id: "prores422hq", label: "ProRes 422 HQ", note: "High-bitrate .mov for professional video editors." },
];

export function backdropSwatchStyle(value: BackgroundSource): React.CSSProperties {
  if (value.kind === "transparent") {
    return {
      backgroundImage: "repeating-conic-gradient(#52525b 0% 25%, #27272a 0% 50%)",
      backgroundSize: "8px 8px",
    };
  }
  return { backgroundColor: value.hex };
}
