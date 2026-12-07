# BG Remover User Guide

## Workflow
1. **Import**: Drag & drop video files or click **Import** (batch import supported; up to 4K, 2 min).
2. **Select**: Hover the viewer to preview smart masks, click to add positive points, `Alt+Click` (or negative tool) to subtract, or use Box and Brush tools. Manage multiple objects in the **Objects** panel.
3. **Correct**: Step frame-by-frame to add more clicks, box selections, or brush strokes. Prompt chips under **Subjects** jump to a prompt frame; **×** removes a prompt and invalidates the masks that followed it. **Undo** / **Redo** are in the viewer toolbar.
4. **Export**: Choose **ProRes 4444 + alpha**, **PNG 16-bit RGBA sequence**, **Matte only**, or **Composite H.264**. Alpha formats keep transparency; only H.264 shows the background picker and composites onto the chosen color. Audio is copied into video formats. Export tracks and renders the current IN–OUT range automatically.
5. **Finish**: **Show last export** reveals the finished file. Hidden subjects are not exported.

## Shortcuts & Modes
- **Step Frame**: `Left` / `Right` arrow keys (hold `Shift` for ten)
- **Play / Pause**: `Space`
- **Set IN / OUT**: `I` / `O`
- **Tools**: `V` select, `B` box, `P` brush add, `E` brush erase, `H` pan
- **Display**: `1` source, `2` mask, `3` cutout, `4` composite
- **Resource Modes** (in **Settings**):
  - **Eco**: `<=50%` duty cycle, 2.5 GB engine budget (auto-selected on battery, thermal fair+, or low RAM).
  - **Balanced**: `<=80%` duty cycle, 4 GB engine budget (AC default).
  - **Max**: `100%` duty cycle, 6 GB engine budget.

## DaVinci Resolve Import Tips
- **ProRes 4444 / 4444 XQ (`.mov`)**: Straight alpha is embedded (`yuva444p10le` / `yuva444p12le`). In Media Pool Clip Attributes, set **Alpha Mode** to **Straight**.
- **PNG / TIFF / EXR 16-bit sequences**: Import as an image sequence; alpha is straight 16-bit RGBA.

## Troubleshooting
- **Windows SmartScreen**: Unsigned builds show "Windows protected your PC". Click **More info** then **Run anyway**.
- **Export is slow**: Exports decode from the original at full resolution; 4K clips take longer than the proxy preview. Keep the IN–OUT range tight while testing.
- **Diagnostics & Logs**: Open **Settings -> Open Logs** or **Diagnostics** to inspect cache usage, GPU backend, and logs.
