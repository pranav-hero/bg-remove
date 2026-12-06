export type AppErrorCode =
  | "E_UNKNOWN"
  | "E_VALIDATION"
  | "E_NOT_FOUND"
  | "E_UNSUPPORTED"
  | "E_IO"
  | "E_CANCELED"
  | "E_TIMEOUT"
  | "E_PROBE"
  | "E_ENGINE"
  | "E_ENCODER"
  | "E_MODEL";

export class AppError extends Error {
  readonly code: AppErrorCode;
  readonly retryable: boolean;
  readonly details?: unknown;

  constructor(code: AppErrorCode, message: string, retryable = false, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.retryable = retryable;
    this.details = details;
  }
}

export interface ErrorEnvelope {
  code: AppErrorCode;
  message: string;
  retryable: boolean;
}

export function toEnvelope(error: unknown): ErrorEnvelope {
  if (error instanceof AppError) {
    return { code: error.code, message: error.message, retryable: error.retryable };
  }
  if (error instanceof Error) {
    return { code: "E_UNKNOWN", message: error.message, retryable: false };
  }
  return { code: "E_UNKNOWN", message: String(error), retryable: false };
}
