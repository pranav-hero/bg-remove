# BG Remover User Guide

## Workflow
1. **Import**: Drag & drop video files or click **Import** (batch import supported; up to 4K, 2 min).
2. **Select**: Hover the viewer to preview smart masks, click to add positive points, `Alt+Click` (or negative tool) to subtract, or use Box and Brush tools. Manage multiple objects in the **Objects** panel.
3. **Track**: Track forward or backward across frames. Step frame-by-frame to add correction clicks or brush strokes anywhere.
4. **Refine**: Adjust **Quality Tier** (`Fast`, `Balanced`, `Best`), edge controls (`Shrink/Grow`, `Feather`, `Softness`, `Clip Black/White`, `Smooth`), `Hair Detail`, `Decontaminate`, and `Stabilize`. Preview updates in real time.
5. **Output**: Choose **Transparent** (`ProRes 4444` / `4444 XQ` `.mov`, `PNG 16-bit`, `TIFF 16-bit`, `EXR 16-bit`), **Matte** (`.mov` or `PNG 16-bit`), or **Composite** (`ProRes 422 HQ`, `H.264`, `H.265`) over transparent, solid color, image, or video background, then enqueue the render.

## Shortcuts & Modes
- **Step Frame**: `Left` / `Right` arrow keys
- **Play / Pause**: `Space`
- **Resource Modes** (in **Settings**):
  - **Eco**: `<=50%` duty cycle, 2.5 GB engine budget (auto-selected on battery, thermal fair+, or low RAM).
  - **Balanced**: `<=80%` duty cycle, 4 GB engine budget (AC default).
  - **Max**: `100%` duty cycle, 6 GB engine budget.

## DaVinci Resolve Import Tips
- **ProRes 4444 / 4444 XQ (`.mov`)**: Straight alpha is embedded (`yuva444p10le` / `yuva444p12le`). In Media Pool Clip Attributes, set **Alpha Mode** to **Straight**.
- **PNG / TIFF / EXR 16-bit sequences**: Import as an image sequence; alpha is straight 16-bit RGBA.

## Troubleshooting
- **Windows SmartScreen**: Unsigned builds show "Windows protected your PC". Click **More info** then **Run anyway**.
- **Slow matting / CPU fallback**: On 8 GB RAM systems, `BiRefNet` falls back from DirectML to CPU automatically if GPU memory is exhausted. Switch to **Fast** tier to skip neural matting and use edge ops only.
- **Diagnostics & Logs**: Open **Settings -> Open Logs** or **Diagnostics** to inspect cache usage, GPU backend, and logs.
