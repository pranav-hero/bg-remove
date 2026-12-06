import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AppError } from "../../shared/app-error";

export interface Binaries {
  ffmpeg: string;
  ffprobe: string;
  binDir: string;
}

function killProcessTree(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === "win32") {
    try {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      killer.on("error", () => {
        try {
          child.kill("SIGKILL");
        } catch {}
      });
    } catch {}
    try {
      child.kill("SIGKILL");
    } catch {}
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

export function resolveBinaries(binDir: string): Binaries {
  const platformDir = `${process.platform === "win32" ? "win" : "mac"}-${process.arch === "arm64" ? "arm64" : "x64"}`;
  const suffix = process.platform === "win32" ? ".exe" : "";
  const root = join(binDir, platformDir);
  const ffmpeg = join(root, `ffmpeg${suffix}`);
  const ffprobe = join(root, `ffprobe${suffix}`);
  if (!existsSync(ffmpeg) || !existsSync(ffprobe)) {
    throw new AppError("E_IO", `ffmpeg binaries missing in ${root}`, false);
  }
  return { ffmpeg, ffprobe, binDir: root };
}

export interface RunOptions {
  args: string[];
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: (values: Record<string, string>) => void;
  stdin?: boolean;
}

export interface RunResult {
  stdout: string;
  stderrTail: string;
  code: number;
}

export function runBinaryBuffer(binary: string, args: string[], signal?: AbortSignal): Promise<{ buffer: Buffer; stderrTail: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    const chunks: Buffer[] = [];
    let stderr = "";
    let aborted = false;
    const kill = () => {
      aborted = true;
      killProcessTree(child);
    };
    signal?.addEventListener("abort", kill, { once: true });
    child.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > 100_000) stderr = stderr.slice(-50_000);
    });
    child.on("error", (error) => reject(new AppError("E_IO", error.message, false)));
    child.on("close", (code) => {
      signal?.removeEventListener("abort", kill);
      if (aborted) {
        reject(new AppError("E_CANCELED", "operation canceled", false));
        return;
      }
      if (code !== 0) {
        reject(new AppError("E_ENCODER", `ffmpeg exited with ${code}: ${stderr.split("\n").slice(-3).join(" ")}`, false));
        return;
      }
      resolve({ buffer: Buffer.concat(chunks), stderrTail: stderr.split("\n").slice(-4).join("\n") });
    });
  });
}

export function runBinary(binary: string, options: RunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, options.args, {
      stdio: [options.stdin ? "pipe" : "ignore", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });

    let stdout = "";
    let stderr = "";
    let killedByAbort = false;

    const kill = () => {
      killedByAbort = true;
      killProcessTree(child);
    };

    const timer = options.timeoutMs
      ? setTimeout(() => {
          killedByAbort = true;
          killProcessTree(child);
        }, options.timeoutMs)
      : null;

    options.signal?.addEventListener("abort", kill, { once: true });

    child.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      if (options.onProgress) {
        const values: Record<string, string> = {};
        for (const line of text.split("\n")) {
          const index = line.indexOf("=");
          if (index > 0) values[line.slice(0, index)] = line.slice(index + 1).trim();
        }
        if (Object.keys(values).length > 0) options.onProgress(values);
      }
      if (stdout.length < 5_000_000) stdout += text;
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
    });

    child.on("error", (error) => {
      if (timer) clearTimeout(timer);
      reject(new AppError("E_IO", error.message, false));
    });

    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", kill);
      if (killedByAbort) {
        reject(new AppError("E_CANCELED", "operation canceled", false));
        return;
      }
      if (code !== 0) {
        reject(new AppError("E_ENCODER", `ffmpeg exited with ${code}: ${stderr.split("\n").slice(-4).join(" ")}`, false));
        return;
      }
      resolve({ stdout, stderrTail: stderr.split("\n").slice(-6).join("\n"), code: code ?? 0 });
    });
  });
}

export interface Capabilities {
  version: string;
  proresK: boolean;
  png16: boolean;
  tiff16: boolean;
  exr: boolean;
  h264Hardware: string[];
  h264Software: boolean;
  hevcHardware: string[];
  hwaccels: string[];
  bits: string;
}

function binaryHash(binaries: Binaries): string {
  const hash = createHash("sha256");
  for (const file of readdirSync(binaries.binDir)) {
    const full = join(binaries.binDir, file);
    if (statSync(full).isFile()) hash.update(file).update(String(statSync(full).size));
  }
  return hash.digest("hex").slice(0, 16);
}

export async function probeCapabilities(binaries: Binaries, cacheDir: string): Promise<Capabilities> {
  const cacheFile = join(cacheDir, `capabilities-v2-${binaryHash(binaries)}.json`);
  if (existsSync(cacheFile)) {
    try {
      return JSON.parse(readFileSync(cacheFile, "utf8")) as Capabilities;
    } catch {
      return computeCapabilities(binaries, cacheFile);
    }
  }
  return computeCapabilities(binaries, cacheFile);
}

async function encoderUsable(binaries: Binaries, name: string): Promise<boolean> {
  try {
    await runBinary(binaries.ffmpeg, {
      args: [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=192x192:d=0.1",
        "-frames:v",
        "1",
        "-c:v",
        name,
        "-f",
        "null",
        "-",
      ],
      timeoutMs: 20_000,
    });
    return true;
  } catch {
    return false;
  }
}

async function usableEncoders(binaries: Binaries, candidates: string[]): Promise<string[]> {
  const usable: string[] = [];
  for (const name of candidates) {
    if (await encoderUsable(binaries, name)) usable.push(name);
  }
  return usable;
}

async function computeCapabilities(binaries: Binaries, cacheFile: string): Promise<Capabilities> {
  const version = await runBinary(binaries.ffmpeg, { args: ["-hide_banner", "-version"] });
  const encoders = await runBinary(binaries.ffmpeg, { args: ["-hide_banner", "-encoders"] });
  const hwaccels = await runBinary(binaries.ffmpeg, { args: ["-hide_banner", "-hwaccels"] });
  const decoderList = await runBinary(binaries.ffmpeg, { args: ["-hide_banner", "-decoders"] });
  const encoderLines = encoders.stdout;
  const h264Candidates = ["h264_videotoolbox", "h264_nvenc", "h264_amf", "h264_qsv"].filter((name) => encoderLines.includes(name));
  const hevcCandidates = ["hevc_videotoolbox", "hevc_nvenc", "hevc_amf", "hevc_qsv"].filter((name) => encoderLines.includes(name));
  const h264Hardware = await usableEncoders(binaries, h264Candidates);
  const hevcHardware = await usableEncoders(binaries, hevcCandidates);
  const capabilities: Capabilities = {
    version: version.stdout.split("\n")[0] ?? "",
    proresK: encoderLines.includes("prores_ks"),
    png16: encoderLines.includes("png") && decoderList.stdout.includes("png"),
    tiff16: encoderLines.includes("tiff"),
    exr: encoderLines.includes("exr"),
    h264Hardware,
    h264Software: encoderLines.includes("libx264") || encoderLines.includes("libopenh264"),
    hevcHardware,
    hwaccels: hwaccels.stdout.split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("Hardware")),
    bits: version.stdout.match(/--enable-gpl|--enable-version3/g)?.join(",") ?? "lgpl",
  };
  writeFileSync(cacheFile, JSON.stringify(capabilities, null, 2), "utf8");
  return capabilities;
}
