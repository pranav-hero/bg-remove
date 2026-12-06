import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";

const root = process.cwd();

const manifests = {
  "mac-arm64": {
    dir: "mac-arm64",
    files: [
      {
        name: "ffmpeg",
        url: "https://ffmpeg.martin-riedl.de/download/macos/arm64/1795952664_N-129349-g67240ca40f/ffmpeg.zip",
        zipSha256: "9d02f5d95ab9f4a9edfd1a6fecd4389ffa1b6dfc918df130bc8c5d15e6cbd8f7",
        fileSha256: "db436f7d2c0bae05c738d700fbca70b8ed39c41e8aafca22d0122fe7daa67d05",
      },
      {
        name: "ffprobe",
        url: "https://ffmpeg.martin-riedl.de/download/macos/arm64/1795952664_N-129349-g67240ca40f/ffprobe.zip",
        zipSha256: "e0bc6ec3e7f30d22e16b4436713811b7406c17497c5a03d0845d78b5ab1a3a14",
        fileSha256: "af14d08aefc5351486d9f143d3276063dc1decdca8b3b74d2a25ebe09b4c7f7d",
      },
    ],
  },
};

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function readZipEntry(buffer, wanted) {
  const eocd = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error("zip end record not found");
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error("bad central directory");
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    if (name.split("/").at(-1) === wanted) {
      const localNameLength = buffer.readUInt16LE(localOffset + 26);
      const localExtraLength = buffer.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const data = buffer.subarray(dataStart, dataStart + compressedSize);
      return method === 8 ? inflateRawSync(data) : Buffer.from(data);
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  throw new Error(`entry ${wanted} not found`);
}

const target = process.argv[2] ?? `${process.platform === "win32" ? "win" : "mac"}-${process.arch === "arm64" ? "arm64" : "x64"}`;
const manifest = manifests[target];
if (!manifest) {
  process.stderr.write(`no download manifest for ${target}\n`);
  process.exit(1);
}

const destination = join(root, "resources", "bin", manifest.dir);
mkdirSync(destination, { recursive: true });

for (const file of manifest.files) {
  const output = join(destination, file.name);
  if (existsSync(output) && sha256(readFileSync(output)) === file.fileSha256) {
    process.stdout.write(`${file.name} already installed\n`);
    continue;
  }
  process.stdout.write(`downloading ${file.url}\n`);
  const response = await fetch(file.url);
  if (!response.ok) {
    process.stderr.write(`download failed for ${file.url}: ${response.status}\n`);
    process.exit(1);
  }
  const zip = Buffer.from(await response.arrayBuffer());
  if (sha256(zip) !== file.zipSha256) {
    process.stderr.write(`zip checksum mismatch for ${file.url}\n`);
    process.exit(1);
  }
  const binary = readZipEntry(zip, file.name);
  if (sha256(binary) !== file.fileSha256) {
    process.stderr.write(`binary checksum mismatch for ${file.name}\n`);
    process.exit(1);
  }
  writeFileSync(output, binary);
  if (process.platform !== "win32") chmodSync(output, 0o755);
  process.stdout.write(`installed ${output}\n`);
}
