import { z } from "zod";

export type BackgroundSource = { kind: "transparent" } | { kind: "solid"; hex: string };

export const backgroundSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("transparent") }),
  z.object({ kind: z.literal("solid"), hex: z.string().min(4).max(9) }),
]);

export const BACKGROUND_PRESETS = {
  black: "#000000",
  white: "#ffffff",
  green: "#00b140",
  blue: "#0047bb",
  gray: "#808080",
} as const;

export function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "").trim();
  const full = clean.length === 3 ? clean.replace(/(.)/g, "$1$1") : clean;
  const num = Number.parseInt(full, 16);
  if (Number.isNaN(num)) return [0, 0, 0];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}
