# Licenses

## Binaries

| Binary | Version | Source | License | Obligations |
|---|---|---|---|---|
| ffmpeg (win-x64) | 9.1 essentials_build | gyan.dev | GPL v3 (build flags include --enable-gpl --enable-version3) | Distributing the binary requires offering the corresponding source and the GPL text; the app stays offline. |
| ffprobe (win-x64) | 9.1 essentials_build | gyan.dev | GPL v3 | Same as ffmpeg. |
| ffmpeg (mac-arm64) | N-129349-g67240ca40f | ffmpeg.martin-riedl.de | GPL v3 (libx264 enabled) | Same as ffmpeg; `scripts/fetch-binaries.mjs mac-arm64` verifies the pinned zip and binary sha256. |
| ffprobe (mac-arm64) | N-129349-g67240ca40f | ffmpeg.martin-riedl.de | GPL v3 | Same as ffmpeg. |

Provisioned binaries: win-x64 ffmpeg 9.1 (gyan.dev), mac-arm64 ffmpeg/ffprobe N-129349 (martin-riedl.de, Mach-O arm64, sha256 db436f7d… and af14d08a…). The macOS capability probe must be logged on a Mac before shipping; see P-8 log.

## Models

Compact 8 GB-optimized bundle (188.5 MB total, offline):

| Id | Role | License | Commercial Use | Status |
|---|---|---|---|---|
| `sam2.1-tiny-video` (`diffusionstudio/sam2.1-tiny-video-onnx-fp16`) | select + track | Apache-2.0 | Yes | bundled (79.3 MB) |
| `birefnet-lite` (`onnx-community/BiRefNet_lite-ONNX`) | matting | MIT | Yes | bundled (109.2 MB) |
| `EdgeTAM` | fast tracker | check | Gated | skipped (not approved) |
| `SAM 3` | segmentation | SAM License | Gated | skipped (not approved) |
| `MatAnyone 2` | person matting | non-commercial | No | skipped (not approved) |

## JavaScript dependencies

All packages keep their own licenses in node_modules. Electron, Next.js, React, zod, zustand, onnxruntime-node (1.31.1, MIT), and shadcn components are MIT or Apache-2.0. No runtime model downloads occur.
