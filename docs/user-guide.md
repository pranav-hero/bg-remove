# BG Remover User Guide

## Workflow
1. **Import**: Drag a video onto the window or click **Import**. MP4, MOV, MKV, and WebM up to 4K are supported.
2. **Select**: Click the subject in the video. Click extra spots to refine the selection, or use **Auto select subject**.
3. **Review**: The viewer switches to **Result**, showing the subject over the chosen background. Switch to **Original** at any time.
4. **Export**: Pick a background and click **Export video**. Choose where to save the file.
   - **Transparent** exports WebM with a real alpha channel.
   - **Black / White / Green** exports H.264 MP4 composited over that color.
   - Audio from the source is kept automatically.
5. **Finish**: Click **Open exported video** to play the finished file.

## Shortcuts
- **Play / Pause**: `Space`
- **Step Frame**: `Left` / `Right` arrow keys
- **First / Last Frame**: `Home` / `End`
- **Zoom**: mouse wheel; middle-drag to pan

## Notes
- The preview uses a lightweight proxy; the export always renders from the original file at full resolution.
- Tracking runs automatically during export. Progress and remaining time are shown in the panel.
- Keep clips short while testing; 4K exports take longer than the proxy preview.
