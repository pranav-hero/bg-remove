import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { runBinary } from "./ffmpeg";

export async function muxAudioIntoVideo(
  ffmpeg: string,
  videoPath: string,
  audioSourcePath: string,
  outputPath: string,
  options?: { audioStartOffsetSec?: number; audioTrimSec?: number; preferPcmForMov?: boolean; signal?: AbortSignal },
): Promise<void> {
  const offset = options?.audioStartOffsetSec ?? 0;
  const trim = Math.max(0, options?.audioTrimSec ?? 0);
  const trimArgs = trim > 0 ? ["-ss", trim.toFixed(6)] : [];
  const isMov = extname(outputPath).toLowerCase() === ".mov";
  const isWebm = extname(outputPath).toLowerCase() === ".webm";
  const tempPath = join(dirname(outputPath), `.${basename(outputPath)}.audio-${randomUUID()}${extname(outputPath)}`);
  const audioArgs = isWebm
    ? ["-c:a", "libopus", "-b:a", "192k"]
    : options?.preferPcmForMov && isMov
      ? ["-c:a", "pcm_s24le"]
      : ["-c:a", "copy"];
  const offsetArgs = offset !== 0 ? ["-itsoffset", String(offset)] : [];

  const runMux = async (codecArgs: string[]) => {
    await runBinary(ffmpeg, {
      signal: options?.signal,
      timeoutMs: 300_000,
      args: [
        "-y",
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        videoPath,
        ...offsetArgs,
        ...trimArgs,
        "-i",
        audioSourcePath,
        "-map",
        "0:v:0",
        "-map",
        "1:a?",
        "-map_metadata",
        "0",
        "-c:v",
        "copy",
        ...codecArgs,
        "-shortest",
        tempPath,
      ],
    });
  };

  try {
    try {
      await runMux(audioArgs);
    } catch {
      if (isMov) {
        await runMux(["-c:a", "pcm_s24le"]);
      } else if (isWebm) {
        await runMux(["-c:a", "libopus", "-ac", "2", "-b:a", "192k"]);
      } else {
        await runMux(["-c:a", "aac", "-b:a", "256k"]);
      }
    }
    await rename(tempPath, outputPath);
  } catch (error) {
    if (existsSync(tempPath)) await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function extractAudioFile(ffmpeg: string, sourcePath: string, outputPath: string, signal?: AbortSignal): Promise<void> {
  await mkdir(dirname(outputPath), { recursive: true });
  await runBinary(ffmpeg, {
    signal,
    timeoutMs: 120_000,
    args: ["-y", "-nostdin", "-hide_banner", "-loglevel", "error", "-i", sourcePath, "-vn", "-c:a", "pcm_s24le", outputPath],
  });
}
