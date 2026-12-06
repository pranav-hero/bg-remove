"use client";

import { useEffect, useRef } from "react";
import type { EventChannel } from "@shared/channels";
import type { EventPayloads, InputOf, IpcResult, OutputOf, RequestName } from "@shared/ipc-contracts";

export class IpcError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, message: string, retryable: boolean) {
    super(message);
    this.name = "IpcError";
    this.code = code;
    this.retryable = retryable;
  }
}

function bridge() {
  if (typeof window === "undefined" || !window.api) {
    throw new IpcError("E_BRIDGE", "desktop bridge is unavailable", false);
  }
  return window.api;
}

export async function request<C extends RequestName>(channel: C, input: InputOf<C>): Promise<OutputOf<C>> {
  const result = (await bridge().invoke(channel, input)) as IpcResult<OutputOf<C>>;
  if (!result.ok) {
    throw new IpcError(result.error.code, result.error.message, result.error.retryable);
  }
  return result.data;
}

export function useIpcEvent<C extends EventChannel>(channel: C, handler: (payload: EventPayloads[C]) => void): void {
  const handlerRef = useRef(handler);

  useEffect(() => {
    handlerRef.current = handler;
  }, [handler]);

  useEffect(() => {
    return bridge().subscribe(channel, (payload) => {
      handlerRef.current(payload as EventPayloads[C]);
    });
  }, [channel]);
}
