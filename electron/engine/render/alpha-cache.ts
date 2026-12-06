import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";

export function hashRefineParams(input: unknown): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex").slice(0, 16);
}

export class AlphaCache {
  constructor(private rootDir: string) {}

  private framePath(key: string, frame: number): string {
    return join(this.rootDir, key, `${String(frame).padStart(6, "0")}.alp`);
  }

  has(key: string, frame: number): boolean {
    return existsSync(this.framePath(key, frame));
  }

  write(key: string, frame: number, alpha: Float32Array): void {
    const dir = join(this.rootDir, key);
    mkdirSync(dir, { recursive: true });
    const quantized = new Uint8Array(alpha.length);
    for (let i = 0; i < alpha.length; i += 1) {
      quantized[i] = Math.max(0, Math.min(255, Math.round(alpha[i]! * 255)));
    }
    writeFileSync(this.framePath(key, frame), deflateSync(quantized, { level: 3 }));
  }

  read(key: string, frame: number): Float32Array | null {
    const file = this.framePath(key, frame);
    if (!existsSync(file)) return null;
    try {
      const raw = inflateSync(readFileSync(file));
      const out = new Float32Array(raw.length);
      for (let i = 0; i < raw.length; i += 1) {
        out[i] = (raw[i] ?? 0) / 255;
      }
      return out;
    } catch {
      return null;
    }
  }
}
