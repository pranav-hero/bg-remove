import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { protocol } from "electron";
import { APP_SCHEME } from "../../shared/constants";
import { devOrigin } from "./dev-server";
import { getMediaBase } from "./services/media-server";

const mimeTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

const scriptHashes = new Set<string>();

export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        corsEnabled: true,
        codeCache: true,
      },
    },
  ]);
}

export async function loadScriptHashes(root: string): Promise<void> {
  try {
    const html = await readFile(join(root, "index.html"), "utf8");
    const pattern = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g;
    for (const match of html.matchAll(pattern)) {
      const inline = match[1] ?? "";
      if (inline.trim().length === 0) continue;
      scriptHashes.add(`'sha256-${createHash("sha256").update(inline).digest("base64")}'`);
    }
  } catch {
    scriptHashes.clear();
  }
}

function mediaOrigin(): string {
  const base = getMediaBase();
  if (!base) return "";
  try {
    return ` ${new URL(base).origin}`;
  } catch {
    return "";
  }
}

function contentSecurityPolicy(isDev: boolean): string {
  const media = mediaOrigin();
  if (isDev) {
    return [
      "default-src 'self' app:",
      "script-src 'self' 'unsafe-eval' 'unsafe-inline' app:",
      "style-src 'self' 'unsafe-inline' app:",
      `img-src 'self' app: blob: data:${media}`,
      `media-src 'self' app: blob:${media}`,
      "font-src 'self' app: data:",
      `connect-src 'self' app: blob: data:${media}${devOrigin() ? ` ${devOrigin()} ws://${new URL(devOrigin()).host}` : ""}`,
      "object-src 'none'",
      "frame-src 'none'",
      "base-uri 'self'",
    ].join("; ");
  }
  const scripts = ["'self'", ...scriptHashes].join(" ");
  return [
    "default-src 'self' app:",
    `script-src ${scripts}`,
    "style-src 'self' 'unsafe-inline' app:",
    `img-src 'self' app: blob: data:${media}`,
    `media-src 'self' app: blob:${media}`,
    "font-src 'self' app: data:",
    `connect-src 'self' app: blob: data:${media}`,
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'self'",
  ].join("; ");
}

function isInside(root: string, candidate: string): boolean {
  const normalizedRoot = normalize(root + sep);
  const normalizedCandidate = normalize(candidate);
  return normalizedCandidate.startsWith(normalizedRoot);
}

function notFound(): Response {
  return new Response("not found", { status: 404, headers: { "content-type": "text/plain" } });
}

export function installAppProtocol(root: string, isDev: boolean): void {
  const csp = contentSecurityPolicy(isDev);

  protocol.handle(APP_SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.hostname !== "bundle") return notFound();

    const decoded = decodeURIComponent(url.pathname);
    if (decoded.includes("\0")) return notFound();

    const relativePath = decoded.replace(/^\/+/, "");
    const target = join(root, relativePath);

    if (!isInside(root, target)) return notFound();
    if (relativePath.split("/").some((part) => part === "..")) return notFound();

    const isNavigation = request.headers.get("accept")?.includes("text/html") ?? false;
    const filePath = relativePath === "" || isNavigation ? join(root, "index.html") : target;

    try {
      const stats = await stat(filePath);
      if (!stats.isFile()) return notFound();
      const data = await readFile(filePath);
      const ext = extname(filePath).toLowerCase();
      const hashed = filePath.includes(`${sep}_next${sep}static${sep}`);
      const headers: Record<string, string> = {
        "content-type": mimeTypes[ext] ?? "application/octet-stream",
        "content-security-policy": csp,
        "x-content-type-options": "nosniff",
        "cache-control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
      };
      return new Response(new Uint8Array(data), { status: 200, headers });
    } catch {
      return notFound();
    }
  });
}
