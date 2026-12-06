import { describe, expect, it } from "vitest";
import { BACKGROUND_PRESETS } from "../../shared/background";
import { compositeStraightAlpha, makeSolidBackgroundRgb, packStraightRgbaBuffer } from "../../electron/engine/refine/compositor";

describe("compositor & backgrounds", () => {
  it("composites alpha=1 exact to source, alpha=0 exact to background, and packs straight RGBA", () => {
    const w = 16;
    const h = 16;
    const fg = new Uint8Array(w * h * 3).fill(200);
    const bg = makeSolidBackgroundRgb(BACKGROUND_PRESETS.green, w, h, 8) as Uint8Array;

    const fullAlpha = new Float32Array(w * h).fill(1);
    const exactFg = compositeStraightAlpha(fg, fullAlpha, bg, w, h, 8) as Uint8Array;
    expect(Buffer.from(exactFg).equals(Buffer.from(fg))).toBe(true);

    const zeroAlpha = new Float32Array(w * h).fill(0);
    const exactBg = compositeStraightAlpha(fg, zeroAlpha, bg, w, h, 8) as Uint8Array;
    expect(Buffer.from(exactBg).equals(Buffer.from(bg))).toBe(true);

    const halfAlpha = new Float32Array(w * h).fill(0.5);
    const blended = compositeStraightAlpha(fg, halfAlpha, bg, w, h, 8) as Uint8Array;
    expect(blended[0]).toBe(100);
    expect(blended[1]).toBe(189);
    expect(blended[2]).toBe(132);

    const packed = packStraightRgbaBuffer(fg, halfAlpha, w, h, 8);
    expect(packed[0]).toBe(200);
    expect(packed[3]).toBe(128);
  });
});
