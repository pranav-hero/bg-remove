import { createHash } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const MODELS = [
  {
    id: "sam2.1-tiny-video",
    role: "select+track",
    repo: "diffusionstudio/sam2.1-tiny-video-onnx-fp16",
    revision: "66673b5db39371b7dd7847f4d3bc0d4f4179b79e",
    license: "Apache-2.0",
    files: [
      {
        name: "vision_encoder.onnx",
        remote: "onnx/vision_encoder.onnx",
        sha256: "24e9ccf5994be5c8dd93ebe771a4cc4f8bb122d0524555ac3ba4e7141710b133",
      },
      {
        name: "mask_decoder.onnx",
        remote: "onnx/mask_decoder.onnx",
        sha256: "6bc158b0d028777ca2e25203ece0f27429c436de39a5c7fe301b3858d6059789",
      },
      {
        name: "memory_attention.onnx",
        remote: "onnx/memory_attention.onnx",
        sha256: "67c4e4da01bc7f501b88294bb19a8200362915ece04e9d7e367a437658f342c9",
      },
      {
        name: "memory_encoder.onnx",
        remote: "onnx/memory_encoder.onnx",
        sha256: "8b2bb6810444cee684ef938b7464c5645653f236014f5497c3db3654818cc7ce",
      },
      {
        name: "pointer_tpos.onnx",
        remote: "onnx/pointer_tpos.onnx",
        sha256: "3ab5bfce40ed01208301b2d8f596b9c9f7f493dcd7e09ef01ec22e5be3694bd7",
      },
    ],
  },
  {
    id: "birefnet-lite",
    role: "matting",
    repo: "onnx-community/BiRefNet_lite-ONNX",
    revision: "de15b22ba131738a16dff04aab8bdf8dc32e3ac1",
    license: "MIT",
    files: [
      {
        name: "model_fp16.onnx",
        remote: "onnx/model_fp16.onnx",
        sha256: "d39b897ceb16ae654c1731f3dba0cf9b368d9cae74b5a57459b455cc8bfec402",
      },
    ],
  },
];

async function hashFile(path) {
  const data = await readFile(path);
  return { sha256: createHash("sha256").update(data).digest("hex"), bytes: data.byteLength };
}

async function downloadFile(url, targetPath) {
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`download failed (${response.status}) for ${url}`);
  }
  const part = `${targetPath}.part`;
  await pipeline(Readable.fromWeb(response.body), createWriteStream(part));
  await rename(part, targetPath);
}

const root = join(process.cwd(), "resources", "models");
const updatePins = process.argv.includes("--write-pins");

for (const model of MODELS) {
  const dir = join(root, model.id);
  await mkdir(dir, { recursive: true });
  const manifestFiles = [];
  let totalBytes = 0;

  for (const file of model.files) {
    const target = join(dir, file.name);
    const url = `https://huggingface.co/${model.repo}/resolve/${model.revision}/${file.remote}`;
    if (!existsSync(target)) {
      console.log(`downloading ${model.id}/${file.name}...`);
      await downloadFile(url, target);
    }
    const { sha256, bytes } = await hashFile(target);
    if (!updatePins && file.sha256 && sha256 !== file.sha256) {
      throw new Error(`sha256 mismatch for ${model.id}/${file.name}: got ${sha256}, expected ${file.sha256}`);
    }
    if (updatePins) console.log(`PIN ${model.id}/${file.name} ${sha256} ${bytes}`);
    totalBytes += bytes;
    manifestFiles.push({ name: file.name, remote: file.remote, sha256, bytes });
  }

  const manifest = {
    id: model.id,
    role: model.role,
    source: `https://huggingface.co/${model.repo}`,
    revision: model.revision,
    license: model.license,
    totalBytes,
    files: manifestFiles,
  };
  await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  console.log(`ready ${model.id}: ${(totalBytes / 1048576).toFixed(1)} MB`);
}
