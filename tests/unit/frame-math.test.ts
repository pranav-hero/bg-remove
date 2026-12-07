import { describe, expect, it } from "vitest";
import { conformRate, clampFrame, formatTimecodeFromSeconds, frameToSeconds, normalizeRange, secondsToFrame, seekSeconds, timecodeFromFrame } from "../../shared/frame-math";
import { fitTransform, imageToScreen, letterboxRect, modelToSource, screenToImage, sourceToModel } from "../../shared/geometry";
import { parseProbe } from "../../shared/probe";

const rates = [
  { fps: { num: 24000, den: 1001 }, label: "23.976" },
  { fps: { num: 24, den: 1 }, label: "24" },
  { fps: { num: 25, den: 1 }, label: "25" },
  { fps: { num: 30000, den: 1001 }, label: "29.97" },
  { fps: { num: 30, den: 1 }, label: "30" },
  { fps: { num: 50, den: 1 }, label: "50" },
  { fps: { num: 60000, den: 1001 }, label: "59.94" },
  { fps: { num: 60, den: 1 }, label: "60" },
  { fps: { num: 120, den: 1 }, label: "120" },
];

describe("frame math", () => {
  it.each(rates)("round trips frame and time at $label", ({ fps }) => {
    for (const frame of [0, 1, 23, 47, 100, 999, 5000]) {
      expect(secondsToFrame(frameToSeconds(frame, fps), fps)).toBe(frame);
    }
  });

  it("seeks to frame centre", () => {
    const fps = { num: 24, den: 1 };
    expect(seekSeconds(0, fps)).toBeCloseTo(0.5 / 24, 10);
    expect(seekSeconds(23, fps)).toBeCloseTo(23.5 / 24, 10);
  });

  it("formats non drop-frame timecode", () => {
    expect(timecodeFromFrame(0, { num: 24, den: 1 })).toBe("00:00:00:00");
    expect(timecodeFromFrame(24 * 61 + 5, { num: 24, den: 1 })).toBe("00:01:01:05");
    expect(timecodeFromFrame(120 * 3600, { num: 120, den: 1 })).toBe("01:00:00:00");
  });

  it("formats drop-frame timecode at exact anchors", () => {
    const fps = { num: 30000, den: 1001 };
    expect(timecodeFromFrame(0, fps)).toBe("00:00:00;00");
    expect(timecodeFromFrame(17982, fps)).toBe("00:10:00;00");
    expect(timecodeFromFrame(107892, fps)).toBe("01:00:00;00");
    expect(timecodeFromFrame(1800, fps)).toBe("00:01:00;02");
    const fps60 = { num: 60000, den: 1001 };
    expect(timecodeFromFrame(35964, fps60)).toBe("00:10:00;00");
    expect(timecodeFromFrame(215784, fps60)).toBe("01:00:00;00");
  });

  it("formats from seconds clamped at zero", () => {
    expect(formatTimecodeFromSeconds(-1, { num: 25, den: 1 })).toBe("00:00:00:00");
    expect(formatTimecodeFromSeconds(2, { num: 25, den: 1 })).toBe("00:00:02:00");
  });

  it("clamps and normalizes ranges", () => {
    expect(clampFrame(-5, 100)).toBe(0);
    expect(clampFrame(500, 100)).toBe(99);
    expect(normalizeRange(80, 20, 100)).toEqual({ start: 20, end: 80 });
  });

  it("conforms near standard rates", () => {
    const result = conformRate({ num: 23976, den: 1000 });
    expect(result.fps).toEqual({ num: 24000, den: 1001 });
    expect(result.conformed).toBe(true);
    const odd = conformRate({ num: 20, den: 1 });
    expect(odd.fps).toEqual({ num: 20, den: 1 });
  });
});

describe("geometry", () => {
  it("letterboxes without upscaling beyond target", () => {
    expect(letterboxRect(1920, 1080, 512)).toEqual({ x: 0, y: 112, width: 512, height: 288 });
    expect(letterboxRect(1080, 1920, 512)).toEqual({ x: 112, y: 0, width: 288, height: 512 });
  });

  it("round trips source and model coordinates under half a pixel", () => {
    const cases = [
      { x: 0, y: 0 },
      { x: 960, y: 540 },
      { x: 1919, y: 1079 },
      { x: 317, y: 201 },
    ];
    for (const point of cases) {
      const model = sourceToModel(point.x, point.y, 1920, 1080, 512);
      const round = modelToSource(model.x, model.y, 1920, 1080, 512);
      expect(Math.abs(round.x - point.x)).toBeLessThan(0.01);
      expect(Math.abs(round.y - point.y)).toBeLessThan(0.01);
    }
  });

  it("round trips screen and image coordinates at every zoom", () => {
    for (const zoom of [0.25, 0.5, 1, 2, 4]) {
      const transform = fitTransform(1920, 1080, 1000, 600, zoom, 13, -9);
      for (const point of [{ x: 0, y: 0 }, { x: 1920, y: 1080 }, { x: 501, y: 333 }]) {
        const screen = imageToScreen(point.x, point.y, transform);
        const round = screenToImage(screen.x, screen.y, transform);
        expect(Math.abs(round.x - point.x)).toBeLessThan(0.01);
        expect(Math.abs(round.y - point.y)).toBeLessThan(0.01);
      }
    }
  });

  it("computes conformed CFR frameCount for VFR streams and strips placeholder color tags", () => {
    const probed = parseProbe({
      streams: [
        {
          codec_type: "video",
          codec_name: "h264",
          width: 320,
          height: 180,
          r_frame_rate: "30/1",
          avg_frame_rate: "48000/1967",
          nb_frames: "48",
          duration: "1.966667",
          pix_fmt: "yuv420p",
          color_primaries: "unknown",
          color_transfer: "unspecified",
          color_space: "reserved",
        },
      ],
      format: { format_name: "mp4", duration: "1.966667" },
    });
    expect(probed.vfr).toBe(true);
    expect(probed.frameCount).toBe(59);
    expect(probed.colorPrimaries).toBeNull();
    expect(probed.colorTransfer).toBeNull();
    expect(probed.colorMatrix).toBeNull();
  });
});
