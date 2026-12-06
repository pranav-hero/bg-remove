# BG Remover Developer Guide

## Architecture Summary
- **Main process (`electron/main`)**: Thin coordinator owning BrowserWindow, `app://` protocol + CSP, Zod-validated IPC router, SQLite (`node:sqlite`), job scheduler, resource governor, and cache manager.
- **Preload (`electron/preload`)**: Strict `contextBridge` API (`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`).
- **Renderer (`src/`)**: Next.js 16 static export (`out/`) with React 19, Tailwind CSS, shadcn/ui, Zustand stores, and canvas mask overlay.
- **Engine (`electron/engine`)**: Utility process running ONNX Runtime (`onnxruntime-node@1.31.1`), FFmpeg/FFprobe (`spawn`/`execFile`, `shell: false`), compressed mask chunk store, tracking, ROI matting, decontamination, stabilization, compositing, and ProRes/sequence encoding.

## Commands
- `npm run dev`: Run Next.js dev server + Electron watcher.
- `npm run check`: TypeScript (`tsc --noEmit` + `tsconfig.electron.json`), zero-comment check (`scripts/check-no-comments.mjs`), and ESLint.
- `npm test`: Run Vitest suite (`26` files, `77` tests).
- `npm run bench`: Run ONNX Runtime backend benchmark + 500-iteration stability check.
- `npm run fixtures`: Generate deterministic synthetic video fixtures (`tests/fixtures`).
- `npm run build`: Build Next.js static export (`out/`), Electron bundles (`dist-electron/`), and package installer (`release/`).

## Models & Packaging
- Models live in `resources/models/` (`sam2.1-tiny-video` fp16 + `birefnet-lite` fp16) and are fetched/verified by `node scripts/fetch-models.mjs`.
- Contracts are documented in `docs/model-contracts.md`.
- `electron-builder.json` packages `out/`, `dist-electron/`, unpacked `onnxruntime-node`, `resources/models/`, `resources/bin/<os>-<arch>/`, and `resources/THIRD_PARTY_NOTICES.txt`, then applies `@electron/fuses` via `scripts/after-pack.mjs`.
