export interface PromptPoint {
  x: number;
  y: number;
  label: 0 | 1;
}

export interface PromptBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface BrushStroke {
  mode: "add" | "erase";
  radiusPx: number;
  points: Array<{ x: number; y: number }>;
}

export interface ObjectPrompts {
  points: PromptPoint[];
  box?: PromptBox | null;
  strokes: BrushStroke[];
}

export interface MaskBbox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MaskCandidate {
  mask: Uint8Array;
  width: number;
  height: number;
  score: number;
  bbox: MaskBbox;
}
