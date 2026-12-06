import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AppError } from "../../shared/app-error";
import { probeCapabilities, resolveBinaries, runBinary } from "../../electron/engine/ffmpeg";

const binDir = join(process.cwd(), "resources", "bin");
const platformDir = `${process.platform === "win32" ? "win" : "mac"}-${process.arch === "arm64" ? "arm64" : "x64"}`;
const available = existsSync(join(binDir, platformDir, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg"));
const binaries = available ? resolveBinaries(binDir) : null;
const fixture = join(process.cwd(), "tests", "fixtures", "counter-24.mp4");
const cache = mkdtempSync(join(tmpdir(), "bgremover-ffmpeg-"));

function runningFfmpegPids(): Set<number> {
  const command =
    process.platform === "win32"
      ? ["tasklist", ["/FI", "IMAGENAME eq ffmpeg.exe", "/FO", "CSV", "/NH"]]
      : ["pgrep", ["-x", "ffmpeg"]];
  const result = spawnSync(command[0] as string, command[1] as string[], { encoding: "utf8" });
  const pids = new Set<number>();
  for (const line of result.stdout.split("\n")) {
    const match = line.match(/^"?ffmpeg[^,]*"?,"?(\d+)"?/) ?? line.match(/^(\d+)$/);
    if (match?.[1]) pids.add(Number(match[1]));
  }
  return pids;
}

describe.skipIf(!binaries)("ffmpeg runner", () => {
  it("probes capabilities from the bundled binary", async () => {
    const capabilities = await probeCapabilities(binaries!, cache);
    expect(capabilities.version).toContain("ffmpeg");
    expect(capabilities.proresK).toBe(true);
    expect(capabilities.png16).toBe(true);
    expect(capabilities.tiff16).toBe(true);
    expect(capabilities.exr).toBe(true);
    expect(capabilities.hwaccels.length).toBeGreaterThan(0);
  });

  it("counts the frames of a fixture through the runner", async () => {
    const result = await runBinary(binaries!.ffmpeg, {
      args: ["-hide_banner", "-nostats", "-progress", "pipe:1", "-i", fixture, "-map", "0:v:0", "-f", "null", "-"],
      timeoutMs: 30_000,
    });
    const matches = [...result.stdout.matchAll(/^frame=(\d+)$/gm)];
    expect(Number(matches.at(-1)?.[1])).toBe(48);
  });

  it("cancels a long encode and leaves no ffmpeg process behind", async () => {
    const controller = new AbortController();
    const before = runningFfmpegPids();
    const pending = runBinary(binaries!.ffmpeg, {
      args: [
        "-hide_banner",
        "-nostdin",
        "-re",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=320x180:rate=30",
        "-t",
        "60",
        "-f",
        "null",
        "-",
      ],
      signal: controller.signal,
      timeoutMs: 60_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "E_CANCELED" });
    await new Promise((resolve) => setTimeout(resolve, 700));
    const after = runningFfmpegPids();
    const leaked = [...after].filter((pid) => !before.has(pid));
    expect(leaked).toEqual([]);
  });

  it("reports a typed error for a missing binary", async () => {
    await expect(runBinary(join(binDir, "missing-ffmpeg"), { args: ["-version"] })).rejects.toBeInstanceOf(AppError);
  });
});
