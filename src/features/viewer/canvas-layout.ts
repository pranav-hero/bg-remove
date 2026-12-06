export interface DisplayRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function layoutCanvasViews(options: {
  canvas: HTMLCanvasElement;
  container: HTMLElement;
  video: HTMLVideoElement;
  zoom: number;
  panX: number;
  panY: number;
}): DisplayRect | null {
  const { canvas, container, video, zoom, panX, panY } = options;
  const width = video.videoWidth;
  const height = video.videoHeight;
  const rect = container.getBoundingClientRect();
  if (width <= 0 || height <= 0 || rect.width <= 0 || rect.height <= 0) return null;

  const scale = Math.min(rect.width / width, rect.height / height) * zoom;
  const drawWidth = width * scale;
  const drawHeight = height * scale;
  const next: DisplayRect = {
    x: (rect.width - drawWidth) / 2 + panX,
    y: (rect.height - drawHeight) / 2 + panY,
    width: drawWidth,
    height: drawHeight,
  };

  const dpr = window.devicePixelRatio || 1;
  const targetW = Math.round(drawWidth * dpr);
  const targetH = Math.round(drawHeight * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
    canvas.style.width = `${drawWidth}px`;
    canvas.style.height = `${drawHeight}px`;
    video.style.width = `${drawWidth}px`;
    video.style.height = `${drawHeight}px`;
  }
  canvas.style.left = `${next.x}px`;
  video.style.left = `${next.x}px`;
  canvas.style.top = `${next.y}px`;
  video.style.top = `${next.y}px`;

  const context = canvas.getContext("2d");
  if (context) {
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, drawWidth, drawHeight);
    context.strokeStyle = "rgba(255,255,255,0.22)";
    context.lineWidth = 1;
    const tickSize = 10;
    context.beginPath();
    context.moveTo(0.5, 0);
    context.lineTo(0.5, tickSize);
    context.moveTo(0, 0.5);
    context.lineTo(tickSize, 0.5);
    context.moveTo(drawWidth - 0.5, 0);
    context.lineTo(drawWidth - 0.5, tickSize);
    context.moveTo(drawWidth, 0.5);
    context.lineTo(drawWidth - tickSize, 0.5);
    context.stroke();
  }
  return next;
}
