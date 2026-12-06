# Architecture (reference)

## §1 Requirements
- One window, one page. No auth, accounts, telemetry, auto-update, extra routes.
- Import any common video (up to 4K, up to 2 min), many files at once (batch).
- Click an object: smart mask. Hover shows predicted mask (auto-complete). Add/subtract points, box, brush. Many objects per clip.
- Track forward/backward. Full manual correction in UI.
- Hair-level edges. Output transparent or over a custom background.
- Result goes to DaVinci Resolve: ProRes 4444 alpha, PNG/TIFF/EXR sequences, matte, composite.
- macOS arm64 (x64 only if editor needs it) and Windows x64.
- Standalone, offline: models, ffmpeg, runtimes bundled. Nothing installed separately. No runtime downloads.
- Fast, quiet, light: must not drain battery, CPU, RAM, disk, or freeze the system.
- Non-goals: audio playback/editing, timeline editing, cloud, plugins.

## §2 Stack
Electron (latest stable), Next.js static export (existing Tailwind + shadcn), TypeScript strict, zustand, zod, onnxruntime (backend chosen in P-16), bundled ffmpeg/ffprobe, sharp, better-sqlite3, esbuild, vitest, electron-builder.

## §3 Processes
- main: thin. Windows, app protocol, IPC router, DB, scheduler, governor, settings. No heavy work.
- renderer: Next UI. Canvas for overlays. No per-frame React state.
- engine (utilityProcess): inference, frame pipelines, mask cache, refine, render.
- ffmpeg/ffprobe: children of engine.
- Control: renderer to main IPC (low rate). Data: renderer to engine MessagePort (hover masks, frames), transferable buffers.
- DB owned by main only.

## §4 Layout
- electron/main: app, window, protocol, ipc, services (paths, logger, settings, db, scheduler, governor, cache)
- electron/preload: bridge
- electron/engine: entry, media, infer, seg, track, masks, refine, render
- shared: ipc contracts, types, geometry, frame math, constants, modes
- features/<name>: UI (shell, clips, viewer, objects, timeline, refine, output, queue, settings)
- resources/bin/<os-arch>: ffmpeg, ffprobe
- resources/models/<id>: onnx + manifest.json
- scripts: fetch-models, bench, fixtures, check-no-comments
- tests: fixtures (generated), golden, e2e
- docs: model-contracts.md, licenses.md, guides
- plan: this plan

## §5 Pipeline
Import → probe → proxy → select (embed, decode prompt) → track (memory) → mask cache → refine (hi-res mask, matting, edge ops, decontaminate, stabilize) → composite → encode.
Interactive work runs on proxy frames at model size. Render runs on the original at full resolution.

## §6 Policies
- Frame index 0-based on a CFR-conformed timeline. One conform rule everywhere.
- Spaces: source px, model px (letterboxed square), low-res mask px. One shared transform util. Pixel centers at +0.5.
- Model frames come from the proxy. Render frames come from the original.
- Alpha is straight (not premultiplied). Composite in encoded space.
- Sources above 8-bit use the 16-bit path. Render never tone-maps. HDR/log gets a fixed display transform for model input and preview only.
- Preserve color tags, start timecode, audio.
- Edge sliders in px normalized to 2160 px height.
- No per-pixel JS loops on full frames: use libvips, GPU, or ffmpeg. Pool and reuse buffers. No sync IO in hot paths.
- Every long operation has progress, cancel, cleanup.

## §7 Targets (initial; calibrate in P-16, record changes in index Decisions)
- Window visible ≤1.0 s, interactive ≤2.5 s from cold start.
- Idle: main+renderer RSS ≤400 MB, CPU ~0%, GPU unused, engine not started.
- UI frame time ≤16 ms idle, ≤33 ms while a job runs.
- Frame embedding ≤1.5 s p95. Hover decode ≤100 ms p95.
- Inference lane idle ≤10% of job time.
- Memory growth ≤5% over 1000 frames. After cancel, back to baseline ±10%.
- Throughput measured in P-16/P-34; goal ≥2x over first naive baseline after P-41.

## §8 Resource modes (initial values)
| Setting | Eco | Balanced | Max |
|---|---|---|---|
| Process priority | low | below normal | normal |
| Duty cycle, heavy jobs | ≤50% | ≤80% | 100% |
| Frames in flight | 1 | 2 | 3-4 |
| Post-proc threads | 2 | cores/2 | cores-1 |
| Engine RSS budget | 2.5 GB | 4 GB | 6 GB |
| Embedding cache | 256 MB | 512 MB | 1 GB |
| Chosen when | battery, thermal fair+, low memory | AC default | user |

## §9 Quality tiers (initial mapping)
| Tier | Tracker | Matting | Stabilizer | Decontaminate |
|---|---|---|---|---|
| Fast | SAM 2.1 tiny @512 | none, edge ops only | off | off |
| Balanced | SAM 2.1 tiny @1024 | 1024 ROI | on | on |
| Best | SAM 2.1 base+ @1024 | HR 2048 ROI | on | on |

## §10 Outputs
- ProRes 4444 .mov with alpha (4444 XQ optional)
- PNG / TIFF 16-bit RGBA sequence, EXR half RGBA if encoder exists
- Matte (gray)
- Composite over background: ProRes 422 HQ, H.264/H.265
- Original audio copied into video outputs

## §11 Conventions
- TypeScript strict. Zero comments. Names carry meaning.
- Files ≤300 lines, one responsibility, small functions.
- Errors: AppError(code, message, retryable). Never swallow. Log via logger only.
- IPC contracts in shared, zod-validated both ways.
- Tests beside code as *.test.ts. Pure logic always unit tested.
- One git commit per task if repo exists: "P{n}.{k} title".
- Add a dependency only when a task needs it. Pin exact version.

## §12 Models (verify in P-15)
| Id | Role | License |
|---|---|---|
| sam2.1-tiny-512, sam2.1-tiny-1024 | select+track | Apache-2.0 |
| sam2.1-base-plus-1024 | select+track | Apache-2.0 |
| birefnet-hr-matting-2048 | matting | MIT |
| birefnet-1024 | matting | MIT |
Gated, need user approval: EdgeTAM (check), SAM 3 (SAM License), MatAnyone 2 (non-commercial).
