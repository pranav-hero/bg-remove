import type { PooledFrame } from "../frames";
import { streamFrames, streamFramesReverse } from "../frames";

export function createProxyStreamLoader(options: {
  ffmpeg: string;
  proxyPath: string;
  fpsNum: number;
  fpsDen: number;
  sourceWidth: number;
  sourceHeight: number;
  readFallback: (frame: number) => Promise<Uint8Array>;
  signal: AbortSignal;
}) {
  let iterator: AsyncGenerator<PooledFrame> | null = null;
  let currentDir: 1 | -1 | 0 = 0;
  let lastRequested = -1;
  const maxBytes = 512 * 512 * 3;
  let activeBounds = { start: 0, end: 0 };

  const close = async () => {
    if (iterator) {
      await iterator.return(undefined).catch(() => undefined);
      iterator = null;
    }
    currentDir = 0;
  };

  const configureRange = async (start: number, end: number) => {
    await close();
    const min = Math.min(start, end);
    const max = Math.max(start, end);
    activeBounds = { start: min, end: max };
    currentDir = end >= start ? 1 : -1;
    lastRequested = -1;
    iterator =
      currentDir === 1
        ? streamFrames({
            ffmpeg: options.ffmpeg,
            input: options.proxyPath,
            start: min,
            end: max,
            fps: { num: options.fpsNum, den: options.fpsDen },
            modelSize: 512,
            sourceWidth: options.sourceWidth,
            sourceHeight: options.sourceHeight,
            signal: options.signal,
          })
        : streamFramesReverse({
            ffmpeg: options.ffmpeg,
            input: options.proxyPath,
            start: min,
            end: max,
            fps: { num: options.fpsNum, den: options.fpsDen },
            modelSize: 512,
            sourceWidth: options.sourceWidth,
            sourceHeight: options.sourceHeight,
            signal: options.signal,
          });
  };

  const load = async (frame: number): Promise<Uint8Array> => {
    if (
      !iterator ||
      frame < activeBounds.start ||
      frame > activeBounds.end ||
      (lastRequested !== -1 &&
        ((currentDir === 1 && frame <= lastRequested) || (currentDir === -1 && frame >= lastRequested)))
    ) {
      return options.readFallback(frame);
    }
    while (true) {
      const next = await iterator.next();
      if (next.done || !next.value) {
        await close();
        return options.readFallback(frame);
      }
      const item = next.value;
      if (item.index === frame) {
        lastRequested = frame;
        const copy = Buffer.allocUnsafe(maxBytes);
        item.data.copy(copy, 0, 0, maxBytes);
        item.release();
        return copy;
      }
      const past = currentDir === 1 ? item.index > frame : item.index < frame;
      item.release();
      if (past) {
        await close();
        return options.readFallback(frame);
      }
    }
  };

  return { configureRange, load, close };
}
