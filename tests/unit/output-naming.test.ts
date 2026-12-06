import { describe, expect, it } from "vitest";
import {
  formatOutputName,
  resolveScopedObjectLabel,
  resolveUniquePath,
  sanitizeSegment,
  timecodeToStartFrame,
} from "../../shared/output-naming";

describe("output naming", () => {
  it("sanitizes invalid characters and Windows reserved names", () => {
    expect(sanitizeSegment('shot:01/<hero>*"?. ')).toBe("shot_01__hero____");
    expect(sanitizeSegment("CON")).toBe("_CON");
    expect(sanitizeSegment("lpt1")).toBe("_lpt1");
    expect(sanitizeSegment("   ")).toBe("untitled");
  });

  it("formats templates with {clip}, {object}, {format}, {date}", () => {
    const name = formatOutputName("{clip}_{object}_{format}_{date}", {
      clip: "Interview:A",
      object: "Person 1",
      format: "prores4444",
      date: "2026-12-02",
    });
    expect(name).toBe("Interview_A_Person 1_prores4444_2026-12-02");
  });

  it("adds numeric suffix on collision", () => {
    const taken = new Set(["/out/clip.mov", "/out/clip-2.mov"]);
    expect(resolveUniquePath("/out/clip.mov", (p) => taken.has(p))).toBe("/out/clip-3.mov");
    expect(resolveUniquePath("/out/fresh.mov", (p) => taken.has(p))).toBe("/out/fresh.mov");
  });

  it("handles per-object vs combined scope and timecode start frames", () => {
    expect(resolveScopedObjectLabel("combined", "Person")).toBe("combined");
    expect(resolveScopedObjectLabel("per-object", "Person/1")).toBe("Person_1");
    expect(timecodeToStartFrame("01:00:00:05", { num: 24, den: 1 })).toBe(86405);
    expect(timecodeToStartFrame(null, { num: 24, den: 1 })).toBe(0);
  });
});
