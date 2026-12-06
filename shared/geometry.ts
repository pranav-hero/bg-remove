export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ImageTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
}

export function letterboxRect(sourceWidth: number, sourceHeight: number, targetSize: number): Rect {
  const scale = Math.min(targetSize / sourceWidth, targetSize / sourceHeight);
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  return {
    x: Math.floor((targetSize - width) / 2),
    y: Math.floor((targetSize - height) / 2),
    width,
    height,
  };
}

export function sourceToModel(x: number, y: number, sourceWidth: number, sourceHeight: number, targetSize: number): { x: number; y: number } {
  const box = letterboxRect(sourceWidth, sourceHeight, targetSize);
  return {
    x: box.x + (x / sourceWidth) * box.width,
    y: box.y + (y / sourceHeight) * box.height,
  };
}

export function modelToSource(x: number, y: number, sourceWidth: number, sourceHeight: number, targetSize: number): { x: number; y: number } {
  const box = letterboxRect(sourceWidth, sourceHeight, targetSize);
  return {
    x: ((x - box.x) / box.width) * sourceWidth,
    y: ((y - box.y) / box.height) * sourceHeight,
  };
}

export function fitTransform(imageWidth: number, imageHeight: number, viewWidth: number, viewHeight: number, zoom = 1, panX = 0, panY = 0): ImageTransform {
  const base = Math.min(viewWidth / imageWidth, viewHeight / imageHeight);
  const scale = base * zoom;
  const width = imageWidth * scale;
  const height = imageHeight * scale;
  return {
    scale,
    offsetX: (viewWidth - width) / 2 + panX,
    offsetY: (viewHeight - height) / 2 + panY,
    width,
    height,
  };
}

export function screenToImage(
  screenX: number,
  screenY: number,
  transform: ImageTransform,
): { x: number; y: number } {
  return {
    x: (screenX - transform.offsetX) / transform.scale,
    y: (screenY - transform.offsetY) / transform.scale,
  };
}

export function imageToScreen(imageX: number, imageY: number, transform: ImageTransform): { x: number; y: number } {
  return {
    x: imageX * transform.scale + transform.offsetX,
    y: imageY * transform.scale + transform.offsetY,
  };
}
