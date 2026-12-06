import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { join, normalize } from "node:path";
import { randomUUID } from "node:crypto";
import { createLogger } from "./logger";

const log = createLogger("media-server");

let server: Server | null = null;
let baseUrl: string | null = null;
const token = randomUUID();
let cacheRoot = "";
const mime: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".bin": "application/octet-stream",
};

function send(res: ServerResponse, status: number, body?: string): void {
  res.statusCode = status;
  res.setHeader("content-type", "text/plain");
  res.end(body ?? "");
}

function handle(req: IncomingMessage, res: ServerResponse): void {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.searchParams.get("token") !== token) {
    send(res, 403, "forbidden");
    return;
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments[0] !== "media" || segments.length !== 3) {
    send(res, 404, "not found");
    return;
  }
  const [, folder, file] = segments;
  if (!folder || !file || !/^[A-Za-z0-9_.-]{1,80}$/.test(file) || file.includes("..")) {
    send(res, 404, "not found");
    return;
  }
  const folders: Record<string, string> = { proxies: "proxies", thumbs: "thumbs", outputs: "outputs" };
  const sub = folders[folder ?? ""];
  if (!sub) {
    send(res, 404, "not found");
    return;
  }
  const full = normalize(join(cacheRoot, sub, file));
  if (!full.startsWith(normalize(cacheRoot))) {
    send(res, 403, "forbidden");
    return;
  }
  if (!existsSync(full)) {
    send(res, 404, "missing");
    return;
  }
  const stats = statSync(full);
  const extension = full.slice(full.lastIndexOf(".")).toLowerCase();
  const contentType = mime[extension] ?? "application/octet-stream";
  const range = req.headers.range;
  res.setHeader("accept-ranges", "bytes");
  res.setHeader("content-type", contentType);
  res.setHeader("cache-control", "no-store");
  res.setHeader("access-control-allow-origin", "*");

  if (range) {
    const match = range.match(/bytes=(\d*)-(\d*)/);
    const start = Number(match?.[1] || 0);
    const end = match?.[2] ? Math.min(Number(match[2]), stats.size - 1) : stats.size - 1;
    if (Number.isNaN(start) || start > end) {
      res.statusCode = 416;
      res.setHeader("content-range", `bytes */${stats.size}`);
      res.end();
      return;
    }
    res.statusCode = 206;
    res.setHeader("content-range", `bytes ${start}-${end}/${stats.size}`);
    res.setHeader("content-length", String(end - start + 1));
    createReadStream(full, { start, end }).pipe(res);
    return;
  }

  res.statusCode = 200;
  res.setHeader("content-length", String(stats.size));
  createReadStream(full).pipe(res);
}

export async function startMediaServer(root: string): Promise<string> {
  cacheRoot = root;
  if (server && baseUrl) return baseUrl;
  server = createServer((req, res) => {
    try {
      handle(req, res);
    } catch (error) {
      log.error("media request failed", { reason: String(error) });
      send(res, 500, "error");
    }
  });
  await new Promise<void>((resolve) => {
    server?.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
  log.info("media server listening", { port });
  return baseUrl;
}

export function getMediaBase(): string {
  return baseUrl ?? "";
}

export function mediaUrl(folder: "proxies" | "thumbs" | "outputs", file: string, version?: number): string {
  if (!baseUrl) return "";
  return `${baseUrl}/media/${folder}/${encodeURIComponent(file)}?token=${token}${version ? `&v=${version}` : ""}`;
}

export function stopMediaServer(): void {
  server?.close();
  server = null;
  baseUrl = null;
}
