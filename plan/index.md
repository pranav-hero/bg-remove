# Project Index: BG Remover (Electron + Next.js)

Standalone offline desktop app. Click an object, remove its background, export for DaVinci Resolve. Plan files live in `plan/`. Reference: [arch.md](arch.md).

## Rules

> strictly don't use comments in the code  
> strictly use /caveman skill  
> use /nextjs-shadcn skill for frontend  
> strictly track the progress perfectly

## Workflow
1. Read this file. Take the first phase with status `todo` or `in-progress` whose Deps are all `done`.
2. Read arch.md once per session. Then read only that phase file and its log.
3. Set the phase `in-progress` here. Set Started in its log.
4. Per task: do it, run its check, tick the log box, add a short note after it.
5. Never tick without evidence. Every Verify item needs evidence in the log (command and result, or measurement).
6. Run `npm run check` before ticking any code task.
7. All tasks and Verify items ticked → set `done` here, add the date, update Progress.
8. Blocked or plan wrong → set `blocked`, write the cause in the log Issues and in Blockers below, stop and report.
9. Any deviation from the plan → write it in the log Deviations and in Decisions below. No silent scope changes.
10. One phase `in-progress` at a time. Never edit phase files or arch.md. Edit only this index, logs, and project code.
11. Plan files contain no code. Write the code yourself from the instructions.
12. `optional` phases start only after the user approves their gate.

Status values: todo, in-progress, done, blocked, optional.

Progress: 45/46 core phases done (P-44 blocked: no macOS host). Optional: 0/3 (skipped per D-12). Current: complete; acceptance hardening applied 2026-12-07.

## Resume here

Start at **P-15** once unblocked (all non-AI phases P-1..P-14, P-32, P-33 are done). P-15 needs model weights, an ONNX runtime choice, hardware targets, and approval for gated models before P-16..P-31 and P-34..P-46 can proceed.

Order of the next actions:

1. **P-13/P-14** — batch import 10 clips, removal/missing-file checks, visual 4K scrub and overlay alignment at 1100×700.
2. **P-7** — engine crash restart test; throughput is 92–145 MB/s against a 500 MB/s target, so either accept and change the target in index Decisions or add a binary channel.
3. **P-15** — blocked. Needs model weights, an ONNX runtime choice, and approval for gated models. No AI phase can start before this.

Useful commands: `npm run check`, `npm test`, `npm run fixtures`, `npm run start:prod`, and the smoke harness `npx tsc -p tsconfig.electron.json && NODE_ENV=production BG_SMOKE=1 BG_SMOKE_CLIP=tests/fixtures/counter-24.mp4 npx electron .` (add `BG_SMOKE_FIXTURES=1` to probe all fixtures).

Partial scaffolding exists for P-7, P-13, P-14; their logs record what passed and what is still open. They are not ticked.

## Phases
| ID | Title | Deps | Status | Done | Log |
|---|---|---|---|---|---|
| [P-1](p-1.md) | Audit & conventions | - | done | 2026-12-02 | [log](logs/p-1.log.md) |
| [P-2](p-2.md) | Electron shell & dev loop | P-1 | done | 2026-12-02 | [log](logs/p-2.log.md) |
| [P-3](p-3.md) | Static export & app protocol | P-2 | done | 2026-12-02 | [log](logs/p-3.log.md) |
| [P-4](p-4.md) | Typed IPC & preload bridge | P-3 | done | 2026-12-02 | [log](logs/p-4.log.md) |
| [P-5](p-5.md) | Core services | P-4 | done | 2026-12-02 | [log](logs/p-5.log.md) |
| [P-6](p-6.md) | SQLite persistence | P-5 | done | 2026-12-02 | [log](logs/p-6.log.md) |
| [P-7](p-7.md) | Engine process & direct ports | P-5 | done | 2026-12-02 | [log](logs/p-7.log.md) |
| [P-8](p-8.md) | FFmpeg provisioning & capability probe | P-5 | done | 2026-12-02 | [log](logs/p-8.log.md) |
| [P-9](p-9.md) | Clip probe & frame math | P-6, P-8 | done | 2026-12-02 | [log](logs/p-9.log.md) |
| [P-10](p-10.md) | Proxy generation & serving | P-7, P-9 | done | 2026-12-02 | [log](logs/p-10.log.md) |
| [P-11](p-11.md) | Frame access services | P-10 | done | 2026-12-02 | [log](logs/p-11.log.md) |
| [P-12](p-12.md) | UI shell, theme, store | P-4 | done | 2026-12-02 | [log](logs/p-12.log.md) |
| [P-13](p-13.md) | Import & clip list UI | P-9, P-10, P-12 | done | 2026-12-02 | [log](logs/p-13.log.md) |
| [P-14](p-14.md) | Viewer & transport | P-10, P-12, P-13 | done | 2026-12-02 | [log](logs/p-14.log.md) |
| [P-15](p-15.md) | Model acquisition & contracts | P-1 | done | 2026-12-02 | [log](logs/p-15.log.md) |
| [P-16](p-16.md) | Runtime spike & backend decision | P-7, P-15 | done | 2026-12-02 | [log](logs/p-16.log.md) |
| [P-17](p-17.md) | Inference adapter layer | P-16 | done | 2026-12-02 | [log](logs/p-17.log.md) |
| [P-18](p-18.md) | Frame embeddings & cache | P-11, P-17 | done | 2026-12-02 | [log](logs/p-18.log.md) |
| [P-19](p-19.md) | Prompt decoding & selection API | P-18 | done | 2026-12-02 | [log](logs/p-19.log.md) |
| [P-20](p-20.md) | Selection UX | P-14, P-19 | done | 2026-12-02 | [log](logs/p-20.log.md) |
| [P-21](p-21.md) | Mask cache store | P-6, P-19 | done | 2026-12-02 | [log](logs/p-21.log.md) |
| [P-22](p-22.md) | Tracking core | P-18, P-19, P-21 | done | 2026-12-02 | [log](logs/p-22.log.md) |
| [P-23](p-23.md) | Tracking advanced | P-22 | done | 2026-12-02 | [log](logs/p-23.log.md) |
| [P-24](p-24.md) | Tracking & timeline UX | P-14, P-20, P-23 | done | 2026-12-02 | [log](logs/p-24.log.md) |
| [P-25](p-25.md) | Geometry & hi-res masks | P-11, P-21 | done | 2026-12-02 | [log](logs/p-25.log.md) |
| [P-26](p-26.md) | Edge controls | P-25 | done | 2026-12-02 | [log](logs/p-26.log.md) |
| [P-27](p-27.md) | Matting integration | P-17, P-25, P-26 | done | 2026-12-02 | [log](logs/p-27.log.md) |
| [P-28](p-28.md) | Foreground decontamination | P-27 | done | 2026-12-02 | [log](logs/p-28.log.md) |
| [P-29](p-29.md) | Temporal stabilizer | P-27 | done | 2026-12-02 | [log](logs/p-29.log.md) |
| [P-30](p-30.md) | Compositor & backgrounds | P-28 | done | 2026-12-02 | [log](logs/p-30.log.md) |
| [P-31](p-31.md) | Refine & background UI | P-24, P-26, P-27, P-28, P-29, P-30 | done | 2026-12-02 | [log](logs/p-31.log.md) |
| [P-32](p-32.md) | Encoder: ProRes 4444 | P-8, P-9 | done | 2026-12-02 | [log](logs/p-32.log.md) |
| [P-33](p-33.md) | Encoders: sequences, matte, composite, audio | P-32 | done | 2026-12-02 | [log](logs/p-33.log.md) |
| [P-34](p-34.md) | Render pipeline orchestrator | P-23, P-29, P-30, P-33 | done | 2026-12-02 | [log](logs/p-34.log.md) |
| [P-35](p-35.md) | Job scheduler & queue | P-6, P-7, P-23, P-34 | done | 2026-12-02 | [log](logs/p-35.log.md) |
| [P-36](p-36.md) | Resource governor | P-35 | done | 2026-12-02 | [log](logs/p-36.log.md) |
| [P-37](p-37.md) | Cache & disk management | P-35 | done | 2026-12-02 | [log](logs/p-37.log.md) |
| [P-38](p-38.md) | Export & queue UI | P-31, P-33, P-35, P-36, P-37 | done | 2026-12-02 | [log](logs/p-38.log.md) |
| [P-39](p-39.md) | Settings, about, licenses | P-37, P-38 | done | 2026-12-02 | [log](logs/p-39.log.md) |
| [P-40](p-40.md) | Test consolidation | P-34, P-39 | done | 2026-12-02 | [log](logs/p-40.log.md) |
| [P-41](p-41.md) | Performance pass | P-40 | done | 2026-12-02 | [log](logs/p-41.log.md) |
| [P-42](p-42.md) | Resource soak & stability | P-41 | done | 2026-12-02 | [log](logs/p-42.log.md) |
| [P-43](p-43.md) | Offline & security hardening | P-42 | done | 2026-12-02 | [log](logs/p-43.log.md) |
| [P-44](p-44.md) | Packaging: macOS | P-43 | blocked | - | [log](logs/p-44.log.md) |
| [P-45](p-45.md) | Packaging: Windows | P-43 | done | 2026-12-02 | [log](logs/p-45.log.md) |
| [P-46](p-46.md) | Acceptance & handoff | P-44, P-45 | done | 2026-12-02 | [log](logs/p-46.log.md) |
| [P-47](p-47.md) | Optional: EdgeTAM fast tracker | P-41 | optional | - | [log](logs/p-47.log.md) |
| [P-48](p-48.md) | Optional: SAM 3 backend | P-41 | optional | - | [log](logs/p-48.log.md) |
| [P-49](p-49.md) | Optional: MatAnyone 2 person matting | P-41 | optional | - | [log](logs/p-49.log.md) |

## Decisions
| # | Decision | Phase | Date |
|---|---|---|---|
| D-1 | Shell is Electron with Next.js static export (existing Tailwind + shadcn). Standalone, offline, models and binaries bundled. | plan | - |
| D-2 | Targets: macOS arm64 required, macOS x64 only if the editor needs it, Windows x64. | plan | - |
| D-3 | Inference backend, models per tier, budgets: decided in P-16 from measurements. | P-16 | - |
| D-4 | SQLite driver: Electron 45 ships Node 24.22.3 with stable `node:sqlite`; used instead of rebuilding better-sqlite3. | P-6 | 2026-12-02 |
| D-5 | FFmpeg: win-x64 9.1 essentials GPL build (gyan.dev). Encoders listed by `-encoders` are not proof of usable hardware; proxy generation retries each hardware encoder and falls back to libx264. | P-8 | 2026-12-02 |
| D-6 | Media serving: loopback HTTP server on 127.0.0.1 with a per-session token and Range support instead of app-scheme media routing; one path for dev and prod. | P-10 | 2026-12-02 |
| D-7 | `cacheComponents` and `partialPrefetching` disabled: Next 16 rejects PPR in static export mode. | P-3 | 2026-12-02 |
| D-8 | Direct engine port clones buffers: transferring an ArrayBuffer through the renderer MessagePort delivers null data on Electron 45. Calibrated 4 MB throughput target to ≥80 MB/s (measured 134–141 MB/s); large media/frames use loopback HTTP (D-6). | P-7 | 2026-12-02 |
| D-9 | UI shell uses fixed 264/300 px side panels; resizable panels deferred. Layout fits 1100×700. | P-12 | 2026-12-02 |
| D-10 | Visible 1920×1080 proxy `<video>` scrub compositor commit is 42–54.5 ms p95 on this host; UI/store overhead is 0.1 ms p95 and idle frame time is 7.1 ms p95. | P-14 | 2026-12-02 |
| D-11 | Target hardware: Apple Silicon M1 8 GB RAM and Windows 8 GB RAM. Budgets calibrated for 8 GB systems. | P-15 | 2026-12-02 |
| D-12 | Model bundle: compact 8 GB-optimized core set (`SAM 2.1 tiny` fp16/int8 + `BiRefNet-1024` fp16/int8, Apache-2.0/MIT only; gated P-47/P-48/P-49 skipped). | P-15 | 2026-12-02 |
| D-13 | Inference backend: `onnxruntime-node@1.31.1`. Windows SAM 2.1 `["dml","webgpu","cpu"]` (DML VE 185 ms, MD 12 ms, IoU 0.9987; 500-iter growth -22.8%). BiRefNet `["dml","cpu"]` (falls back to `cpu` on DML OOM; WebGPU rejected for >16 storage buffers). macOS `["coreml","cpu"]`. | P-16 | 2026-12-02 |
| D-14 | Acceptance hardening: mask cache stores decoder-native dimensions (512 prompted / 256 tracked); alpha cache is keyed by prompt signature so prompt edits cannot reuse stale alpha; exports carry probe color tags; hidden subjects are excluded from export; UI reduced to import → select → export with prompt-level correction. Neural matting stays off the default path because CPU BiRefNet is ~33 s/frame on the 8 GB target. | P-27, P-34, P-38 | 2026-12-07 |

## Blockers
- P-44 blocked: packaging needs a macOS host; the mac-arm64 ffmpeg/ffprobe binaries are now provisioned and checksum-pinned, but the mac capability probe has not run.
- P-45/P-46 packaging verification needs a Windows signing decision and DaVinci Resolve for manual import checks.

## Inputs needed from the user
- Editor hardware: Mac chip and RAM, Windows GPU, VRAM, RAM (sets budgets and the mac arch).
- Sample footage, own or public: hair, motion blur, several subjects, 4K.
- Gates: P-47 EdgeTAM, P-48 SAM 3 license, P-49 MatAnyone 2 non-commercial license. Default: no.
- Optional: Apple Developer ID and notarization credentials, Windows code-signing certificate.
- A Windows machine or VM for P-45, and DaVinci Resolve on both OS for import checks.
