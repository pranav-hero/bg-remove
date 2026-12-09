import { letterboxRect, modelToSource } from "../../../shared/geometry";
import type { MaskCandidate, PromptPoint } from "../../../shared/selection";
import type { MaskDecoderService } from "./decoder";
import type { FrameEmbeddings } from "./embeddings";

const PROBE_SETS: ReadonlyArray<ReadonlyArray<{ fx: number; fy: number }>> = [
  [{ fx: 0.5, fy: 0.35 }, { fx: 0.5, fy: 0.5 }, { fx: 0.5, fy: 0.65 }],
  [{ fx: 0.5, fy: 0.45 }],
  [{ fx: 0.5, fy: 0.35 }, { fx: 0.5, fy: 0.5 }],
  [{ fx: 0.5, fy: 0.5 }],
  [{ fx: 0.5, fy: 0.32 }],
  [{ fx: 0.38, fy: 0.48 }, { fx: 0.62, fy: 0.48 }],
];

function findSalientPeaks(
  rgb: Uint8Array,
  box: { x: number; y: number; width: number; height: number },
  size = 512,
): Array<{ mx: number; my: number }> {
  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  let bgCount = 0;
  const x0 = box.x;
  const y0 = box.y;
  const x1 = box.x + box.width - 1;
  const y1 = box.y + box.height - 1;
  for (let x = x0; x <= x1; x += 4) {
    for (const y of [y0 + 2, y1 - 2]) {
      if (y < y0 || y > y1) continue;
      const p = (y * size + x) * 3;
      bgR += rgb[p] ?? 0;
      bgG += rgb[p + 1] ?? 0;
      bgB += rgb[p + 2] ?? 0;
      bgCount += 1;
    }
  }
  for (let y = y0; y <= y1; y += 4) {
    for (const x of [x0 + 2, x1 - 2]) {
      if (x < x0 || x > x1) continue;
      const p = (y * size + x) * 3;
      bgR += rgb[p] ?? 0;
      bgG += rgb[p + 1] ?? 0;
      bgB += rgb[p + 2] ?? 0;
      bgCount += 1;
    }
  }
  if (bgCount === 0) return [];
  bgR /= bgCount;
  bgG /= bgCount;
  bgB /= bgCount;

  const cols = 12;
  const rows = 12;
  const cells: Array<{ mx: number; my: number; score: number }> = [];
  for (let gy = 1; gy < rows - 1; gy += 1) {
    for (let gx = 1; gx < cols - 1; gx += 1) {
      const cx = Math.round(x0 + ((gx + 0.5) / cols) * box.width);
      const cy = Math.round(y0 + ((gy + 0.5) / rows) * box.height);
      let colorDiff = 0;
      let edgeEnergy = 0;
      let count = 0;
      const halfW = Math.max(4, Math.floor(box.width / (cols * 2)));
      const halfH = Math.max(4, Math.floor(box.height / (rows * 2)));
      for (let py = Math.max(y0 + 1, cy - halfH); py <= Math.min(y1 - 1, cy + halfH); py += 3) {
        for (let px = Math.max(x0 + 1, cx - halfW); px <= Math.min(x1 - 1, cx + halfW); px += 3) {
          const p = (py * size + px) * 3;
          const r = rgb[p] ?? 0;
          const g = rgb[p + 1] ?? 0;
          const b = rgb[p + 2] ?? 0;
          colorDiff += Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB);
          const pr = (py * size + (px + 1)) * 3;
          const pd = ((py + 1) * size + px) * 3;
          edgeEnergy +=
            Math.abs(r - (rgb[pr] ?? r)) +
            Math.abs(g - (rgb[pr + 1] ?? g)) +
            Math.abs(r - (rgb[pd] ?? r)) +
            Math.abs(g - (rgb[pd + 1] ?? g));
          count += 1;
        }
      }
      if (count === 0) continue;
      const dx = (gx + 0.5) / cols - 0.5;
      const dy = (gy + 0.5) / rows - 0.5;
      const centerWeight = Math.exp(-(dx * dx + dy * dy) * 3.2);
      const score = ((colorDiff / count) + (edgeEnergy / count) * 1.6) * centerWeight;
      cells.push({ mx: cx, my: cy, score });
    }
  }
  cells.sort((a, b) => b.score - a.score);
  const picked: Array<{ mx: number; my: number }> = [];
  for (const cell of cells) {
    if (picked.every((p) => Math.hypot(p.mx - cell.mx, p.my - cell.my) > Math.min(box.width, box.height) * 0.14)) {
      picked.push({ mx: cell.mx, my: cell.my });
      if (picked.length >= 4) break;
    }
  }
  return picked;
}

function scoreCandidate(
  candidate: MaskCandidate,
  box: { x: number; y: number; width: number; height: number },
  multiPoint: boolean,
): number {
  const { mask, width, score } = candidate;
  let fg = 0;
  for (let y = box.y; y < box.y + box.height; y += 1) {
    const row = y * width;
    for (let x = box.x; x < box.x + box.width; x += 1) {
      if ((mask[row + x] ?? 0) >= 128) fg += 1;
    }
  }
  const areaRatio = fg / Math.max(1, box.width * box.height);
  if (areaRatio < 0.02 || areaRatio > 0.85) return -1;

  const topCorners: ReadonlyArray<readonly [number, number]> = [
    [box.x + 2, box.y + 2],
    [box.x + box.width - 3, box.y + 2],
  ];
  const bottomCorners: ReadonlyArray<readonly [number, number]> = [
    [box.x + 2, box.y + box.height - 3],
    [box.x + box.width - 3, box.y + box.height - 3],
  ];
  let topHits = 0;
  for (const [cx, cy] of topCorners) {
    if ((mask[cy * width + cx] ?? 0) >= 128) topHits += 1;
  }
  let bottomHits = 0;
  for (const [cx, cy] of bottomCorners) {
    if ((mask[cy * width + cx] ?? 0) >= 128) bottomHits += 1;
  }

  const areaBonus = areaRatio >= 0.12 && areaRatio <= 0.65 ? 1.06 : areaRatio < 0.08 ? 0.92 : 1.0;
  return score * (1 - topHits * 0.28 - bottomHits * 0.1) * (multiPoint ? 1.04 : 1) * areaBonus;
}

export async function autoDetectSubjectMask(options: {
  decoder: MaskDecoderService;
  embeddings: FrameEmbeddings;
  sourceWidth: number;
  sourceHeight: number;
  rgb?: Uint8Array;
}): Promise<{ candidate: MaskCandidate; points: PromptPoint[] }> {
  const box = letterboxRect(options.sourceWidth, options.sourceHeight, 512);
  let bestScore = -1;
  let bestCandidate: MaskCandidate | null = null;
  let bestPoints: PromptPoint[] = [];

  const candidatePointSets: PromptPoint[][] = PROBE_SETS.map((probe) =>
    probe.map((p) => ({
      x: Math.round(p.fx * options.sourceWidth),
      y: Math.round(p.fy * options.sourceHeight),
      label: 1 as const,
    })),
  );

  if (options.rgb) {
    const peaks = findSalientPeaks(options.rgb, box, 512).map((p) => {
      const src = modelToSource(p.mx, p.my, options.sourceWidth, options.sourceHeight, 512);
      return {
        x: Math.max(0, Math.min(options.sourceWidth, Math.round(src.x))),
        y: Math.max(0, Math.min(options.sourceHeight, Math.round(src.y))),
        label: 1 as const,
      };
    });
    for (const peak of peaks) candidatePointSets.unshift([peak]);
    if (peaks.length >= 2) candidatePointSets.unshift([peaks[0]!, peaks[1]!]);
  }

  for (const points of candidatePointSets) {
    const decoded = await options.decoder.decodeFromEmbeddings(options.embeddings, {
      points,
      sourceWidth: options.sourceWidth,
      sourceHeight: options.sourceHeight,
    });
    const candidate = decoded.candidates[decoded.bestIndex];
    if (!candidate) continue;
    const rank = scoreCandidate(candidate, box, points.length > 1);
    if (rank > bestScore) {
      bestScore = rank;
      bestCandidate = candidate;
      bestPoints = points;
    }
  }

  if (!bestCandidate) {
    const fallbackPoints: PromptPoint[] = [
      { x: Math.round(options.sourceWidth * 0.5), y: Math.round(options.sourceHeight * 0.5), label: 1 },
    ];
    const fallback = await options.decoder.decodeFromEmbeddings(options.embeddings, {
      points: fallbackPoints,
      sourceWidth: options.sourceWidth,
      sourceHeight: options.sourceHeight,
    });
    return {
      candidate: fallback.candidates[fallback.bestIndex]!,
      points: fallbackPoints,
    };
  }

  return { candidate: bestCandidate, points: bestPoints };
}
