"use client";

import { IpcError } from "./ipc";

const messages: Record<string, string> = {
  E_ENGINE: "Engine stopped. Retry the action.",
  E_ENCODER: "Media encoding failed.",
  E_IO: "File cannot be read or written.",
  E_UNSUPPORTED: "Unsupported media format.",
  E_PROBE: "Clip metadata could not be read.",
  E_CANCELED: "Canceled.",
  E_TIMEOUT: "Operation took too long.",
  E_NOT_FOUND: "Clip was not found.",
  E_VALIDATION: "Invalid request.",
  E_MODEL: "Model is unavailable.",
  E_BRIDGE: "Desktop bridge unavailable.",
};

const detailFirst = new Set(["E_VALIDATION", "E_NOT_FOUND", "E_CANCELED"]);

export function humanError(error: unknown): string {
  if (error instanceof IpcError || error instanceof Error) {
    const code = (error as { code?: string }).code;
    if (code && messages[code] && !detailFirst.has(code)) return messages[code];
    if (error.message) return error.message;
    return code ? (messages[code] ?? code) : "Unknown error";
  }
  return String(error);
}
