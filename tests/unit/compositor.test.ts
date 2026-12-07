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

  it("preserves full 16-bit precision for 10-bit rgb48le sources and expands 8-bit to rgba64le cleanly", () => {
    const w = 8;
    const h = 8;
    const fg16 = new Uint16Array(w * h * 3).fill(50000);
    const bg16 = makeSolidBackgroundRgb(BACKGROUND_PRESETS.green, w, h, 10) as Uint16Array;
    expect(bg16[1]).toBe(Math.round((177 / 255) * 65535));

    const halfAlpha = new Float32Array(w * h).fill(0.5);
    const fullAlpha = new Float32Array(w * h).fill(1);
    const compFull = compositeStraightAlpha(fg16, fullAlpha, bg16, w, h, 10) as Uint16Array;
    expect(compFull[0]).toBe(50000);

    const packed10 = packStraightRgbaBuffer(fg16, halfAlpha, w, h, 10) as unknown as Uint8Array;
    const u16View = new Uint16Array(packed10.buffer, packed10.byteOffset, packed10.byteLength / 2);
    expect(u16View[0]).toBe(50000);
    expect(u16View[3]).toBe(Math.round(0.5 * 65535));

    const fg8 = new Uint8Array(w * h * 3).fill(255);
    const packed16From8 = packStraightRgbaBuffer(fg8, fullAlpha, w, h, 16) as unknown as Uint8Array;
    const u16From8 = new Uint16Array(packed16From8.buffer, packed16From8.byteOffset, packed16From8.byteLength / 2);
    expect(u16From8[0]).toBe(65535);
    expect(u16From8[3]).toBe(65535);
  });
});
