import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, truncateSync, writeSync, closeSync, fsyncSync } from "node:fs";
import { join } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import type { BrushStroke, MaskBbox } from "../../../shared/selection";
import { applyBrushStrokes } from "../seg/decoder";

export type MaskState = "prompted" | "tracked" | "stale";

export interface MaskRecordInput {
  frame: number;
  width: number;
  height: number;
  bbox: MaskBbox;
  score: number;
  state: MaskState;
  modelId: string;
  promptHash: string;
  mask: Uint8Array;
  brushStrokes?: BrushStroke[];
  sourceWidth?: number;
  sourceHeight?: number;
}

export interface MaskRecord extends MaskRecordInput {
  compressedBytes: number;
}

const CHUNK_SIZE = 64;
const MAGIC = Buffer.from("BGMK");
const END_TAG = Buffer.from("END!");
const HEADER_BYTES = 12;

interface RecordMeta {
  frame: number;
  width: number;
  height: number;
  bbox: MaskBbox;
  score: number;
  state: MaskState;
  modelId: string;
  promptHash: string;
  brushStrokes?: BrushStroke[];
  sourceWidth?: number;
  sourceHeight?: number;
}

export class MaskCacheStore {
  private lru = new Map<string, MaskRecord>();

  constructor(
    private rootDir: string,
    private maxLruEntries = 128,
  ) {}

  private objectDir(clipId: string, objectId: string): string {
    return join(this.rootDir, clipId, objectId);
  }

  private chunkPath(clipId: string, objectId: string, frame: number): string {
    const chunkIndex = Math.floor(frame / CHUNK_SIZE);
    return join(this.objectDir(clipId, objectId), `chunk-${String(chunkIndex).padStart(5, "0")}.bin`);
  }

  private lruKey(clipId: string, objectId: string, frame: number): string {
    return `${clipId}:${objectId}:${frame}`;
  }

  private putLru(clipId: string, objectId: string, record: MaskRecord): void {
    const key = this.lruKey(clipId, objectId, record.frame);
    if (this.lru.has(key)) this.lru.delete(key);
    this.lru.set(key, record);
    while (this.lru.size > this.maxLruEntries) {
      const oldest = this.lru.keys().next().value;
      if (!oldest) break;
      this.lru.delete(oldest);
    }
  }

  private parseChunk(file: string): Map<number, MaskRecord> {
    const map = new Map<number, MaskRecord>();
    if (!existsSync(file)) return map;
    const raw = readFileSync(file);
    if (raw.byteLength < HEADER_BYTES || !raw.subarray(0, 4).equals(MAGIC)) {
      return map;
    }
    let offset = HEADER_BYTES;
    let validEnd = HEADER_BYTES;
    while (offset + 8 <= raw.byteLength) {
      const metaLen = raw.readUInt32LE(offset);
      const dataLen = raw.readUInt32LE(offset + 4);
      const total = 8 + metaLen + dataLen + 4;
      if (offset + total > raw.byteLength) break;
      const tail = raw.subarray(offset + total - 4, offset + total);
      if (!tail.equals(END_TAG)) break;
      try {
        const meta = JSON.parse(raw.subarray(offset + 8, offset + 8 + metaLen).toString("utf8")) as RecordMeta;
        const compressed = raw.subarray(offset + 8 + metaLen, offset + 8 + metaLen + dataLen);
        const mask = new Uint8Array(inflateSync(compressed));
        map.set(meta.frame, { ...meta, mask, compressedBytes: dataLen });
        validEnd = offset + total;
      } catch {
        break;
      }
      offset += total;
    }
    if (validEnd < raw.byteLength) {
      truncateSync(file, validEnd);
    }
    return map;
  }

  private encodeRecord(input: MaskRecordInput): { packet: Buffer; compressedBytes: number } {
    const compressed = deflateSync(input.mask, { level: 6 });
    const meta: RecordMeta = {
      frame: input.frame,
      width: input.width,
      height: input.height,
      bbox: input.bbox,
      score: input.score,
      state: input.state,
      modelId: input.modelId,
      promptHash: input.promptHash,
      brushStrokes: input.brushStrokes,
      sourceWidth: input.sourceWidth,
      sourceHeight: input.sourceHeight,
    };
    const metaBuf = Buffer.from(JSON.stringify(meta), "utf8");
    const header = Buffer.allocUnsafe(8);
    header.writeUInt32LE(metaBuf.byteLength, 0);
    header.writeUInt32LE(compressed.byteLength, 4);
    const packet = Buffer.concat([header, metaBuf, compressed, END_TAG]);
    return { packet, compressedBytes: compressed.byteLength };
  }

  write(clipId: string, objectId: string, input: MaskRecordInput): MaskRecord {
    const dir = this.objectDir(clipId, objectId);
    mkdirSync(dir, { recursive: true });
    const file = this.chunkPath(clipId, objectId, input.frame);
    let existingMap: Map<number, MaskRecord> | null = null;
    if (!existsSync(file)) {
      const fd = openSync(file, "w");
      const head = Buffer.allocUnsafe(HEADER_BYTES);
      MAGIC.copy(head, 0);
      head.writeUInt16LE(1, 4);
      head.writeUInt16LE(input.width, 6);
      head.writeUInt16LE(input.height, 8);
      head.writeUInt16LE(1, 10);
      writeSync(fd, head);
      fsyncSync(fd);
      closeSync(fd);
    } else {
      existingMap = this.parseChunk(file);
    }

    const { packet, compressedBytes } = this.encodeRecord(input);
    const stored: MaskRecord = { ...input, mask: new Uint8Array(input.mask), compressedBytes };
    if (existingMap && existingMap.has(input.frame)) {
      existingMap.set(input.frame, stored);
      this.rewriteChunk(file, [...existingMap.values()]);
    } else {
      const fd = openSync(file, "a");
      try {
        writeSync(fd, packet);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    }

    this.putLru(clipId, objectId, stored);
    return stored;
  }

  read(clipId: string, objectId: string, frame: number): MaskRecord | null {
    const key = this.lruKey(clipId, objectId, frame);
    let record = this.lru.get(key) ?? null;
    if (!record) {
      const file = this.chunkPath(clipId, objectId, frame);
      const map = this.parseChunk(file);
      record = map.get(frame) ?? null;
      if (record) this.putLru(clipId, objectId, record);
    }
    if (!record) return null;
    if (record.brushStrokes && record.brushStrokes.length > 0 && record.sourceWidth && record.sourceHeight) {
      const copy = new Uint8Array(record.mask);
      applyBrushStrokes(copy, record.width, record.height, record.brushStrokes, record.sourceWidth, record.sourceHeight, 512);
      return { ...record, mask: copy };
    }
    return record;
  }

  readRange(clipId: string, objectId: string, startFrame: number, endFrame: number): MaskRecord[] {
    const out: MaskRecord[] = [];
    for (let f = startFrame; f <= endFrame; f += 1) {
      const rec = this.read(clipId, objectId, f);
      if (rec) out.push(rec);
    }
    return out;
  }

  coverage(clipId: string, objectId: string): Array<{ frame: number; state: MaskState }> {
    const dir = this.objectDir(clipId, objectId);
    if (!existsSync(dir)) return [];
    const files = readdirSync(dir).filter((name) => name.startsWith("chunk-") && name.endsWith(".bin")).sort();
    const result: Array<{ frame: number; state: MaskState }> = [];
    for (const file of files) {
      const map = this.parseChunk(join(dir, file));
      for (const rec of map.values()) {
        result.push({ frame: rec.frame, state: rec.state });
      }
    }
    return result.sort((a, b) => a.frame - b.frame);
  }

  invalidate(clipId: string, objectId: string, fromFrame: number, toFrame: number): number {
    const dir = this.objectDir(clipId, objectId);
    if (!existsSync(dir)) return 0;
    let count = 0;
    const files = readdirSync(dir).filter((name) => name.startsWith("chunk-") && name.endsWith(".bin"));
    for (const file of files) {
      const full = join(dir, file);
      const map = this.parseChunk(full);
      let changed = false;
      for (const [frame, rec] of map) {
        if (frame >= fromFrame && frame <= toFrame && rec.state !== "stale") {
          map.set(frame, { ...rec, state: "stale" });
          this.lru.delete(this.lruKey(clipId, objectId, frame));
          changed = true;
          count += 1;
        }
      }
      if (changed) {
        this.rewriteChunk(full, [...map.values()]);
      }
    }
    return count;
  }

  private rewriteChunk(file: string, records: MaskRecord[]): void {
    const first = records[0];
    if (!first) return;
    const fd = openSync(file, "w");
    try {
      const head = Buffer.allocUnsafe(HEADER_BYTES);
      MAGIC.copy(head, 0);
      head.writeUInt16LE(1, 4);
      head.writeUInt16LE(first.width, 6);
      head.writeUInt16LE(first.height, 8);
      head.writeUInt16LE(1, 10);
      writeSync(fd, head);
      for (const rec of records) {
        const { packet } = this.encodeRecord(rec);
        writeSync(fd, packet);
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  deleteFrame(clipId: string, objectId: string, frame: number): boolean {
    this.lru.delete(this.lruKey(clipId, objectId, frame));
    const file = this.chunkPath(clipId, objectId, frame);
    if (!existsSync(file)) return false;
    const map = this.parseChunk(file);
    if (!map.delete(frame)) return false;
    if (map.size === 0) {
      rmSync(file, { force: true });
    } else {
      this.rewriteChunk(file, [...map.values()]);
    }
    return true;
  }

  deleteObject(clipId: string, objectId: string): void {
    for (const key of this.lru.keys()) {
      if (key.startsWith(`${clipId}:${objectId}:`)) this.lru.delete(key);
    }
    rmSync(this.objectDir(clipId, objectId), { recursive: true, force: true });
  }

  deleteClip(clipId: string): void {
    for (const key of this.lru.keys()) {
      if (key.startsWith(`${clipId}:`)) this.lru.delete(key);
    }
    rmSync(join(this.rootDir, clipId), { recursive: true, force: true });
  }
}
