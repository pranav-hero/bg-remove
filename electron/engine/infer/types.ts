import type { Settings } from "../../../shared/settings";

export type ResourceMode = Settings["resourceMode"];

export type TensorDtype = "float32" | "int32" | "uint8";
export type TensorArray = Float32Array | Int32Array | Uint8Array;
export type InferProvider = "dml" | "webgpu" | "coreml" | "cpu";

export interface TensorData {
  dtype: TensorDtype;
  dims: readonly number[];
  data: TensorArray;
}

export interface GraphTensorMeta {
  name: string;
  dtype: string;
  dims: readonly (number | string)[];
}

export interface SessionMetadata {
  inputs: GraphTensorMeta[];
  outputs: GraphTensorMeta[];
  provider: InferProvider;
}

export interface RunMetric {
  modelKey: string;
  provider: InferProvider;
  queueWaitMs: number;
  runMs: number;
  timestamp: number;
}

export interface InferLoadOptions {
  modelPath: string;
  modelKey: string;
  providers?: InferProvider[];
  resourceMode?: ResourceMode;
  warmupFeeds?: Record<string, TensorData>;
}

export interface InferSession {
  readonly provider: InferProvider;
  readonly metadata: SessionMetadata;
  run(feeds: Record<string, TensorData>): Promise<Record<string, TensorData>>;
  dispose(): Promise<void>;
}
