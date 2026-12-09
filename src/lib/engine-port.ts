"use client";

import { request } from "./ipc";

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

let port: MessagePort | null = null;
let acquire: Promise<MessagePort> | null = null;
const pending = new Map<string, Pending>();
const waiters = new Map<string, (value: unknown) => void>();

function attach(next: MessagePort): void {
  if (port && port !== next) port.close();
  port = next;
  next.onmessage = (event: MessageEvent) => {
    const message = event.data as { kind?: string; id?: string; ok?: boolean; result?: unknown; error?: { message?: string } };
    if (message.kind === "response" && message.id) {
      const entry = pending.get(message.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(message.id);
      if (message.ok) entry.resolve(message.result);
      else entry.reject(new Error(message.error?.message ?? "engine port error"));
      return;
    }
    if (message.kind === "event" && message.id) waiters.get(message.id)?.(message.result);
  };
  next.start();
}

export function resetEnginePort(reason: string): void {
  const active = port;
  port = null;
  acquire = null;
  for (const entry of pending.values()) {
    clearTimeout(entry.timer);
    entry.reject(new Error(`engine port closed: ${reason}`));
  }
  pending.clear();
  if (active) {
    try {
      active.close();
    } catch {}
  }
}

export function listenForEnginePort(): () => void {
  const handler = (event: MessageEvent) => {
    if (event.data && (event.data as { type?: string }).type === "bg-engine-port" && event.ports[0]) {
      attach(event.ports[0]);
      acquire = Promise.resolve(event.ports[0]);
    }
  };
  window.addEventListener("message", handler);
  return () => window.removeEventListener("message", handler);
}

export async function ensureEnginePort(): Promise<MessagePort> {
  if (port) return port;
  if (!acquire) {
    acquire = new Promise<MessagePort>((resolve, reject) => {
      const stop = listenForEnginePort();
      const timer = setTimeout(() => {
        stop();
        acquire = null;
        reject(new Error("engine port timeout"));
      }, 15000);
      void request("engine:port", {}).then(
        () => {
          const check = setInterval(() => {
            if (!port) return;
            clearInterval(check);
            clearTimeout(timer);
            stop();
            resolve(port);
          }, 20);
        },
        (error: unknown) => {
          clearTimeout(timer);
          stop();
          acquire = null;
          reject(error instanceof Error ? error : new Error(String(error)));
        },
      );
    });
  }
  return acquire;
}

function requestOnce<T>(target: MessagePort, method: string, payload: unknown, transfer: Transferable[]): Promise<T> {
  const id = crypto.randomUUID();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`engine port timeout on ${method}`));
    }, 120000);
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
    target.postMessage({ kind: "request", id, method, payload }, transfer);
  });
}

export async function engineCall<T>(method: string, payload: unknown, transfer: Transferable[] = []): Promise<T> {
  const target = await ensureEnginePort();
  try {
    return await requestOnce<T>(target, method, payload, transfer);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes("timeout") && !message.includes("closed")) throw error;
    if (port) port.close();
    port = null;
    acquire = null;
    const retry = await ensureEnginePort();
    return requestOnce<T>(retry, method, payload, []);
  }
}

export async function benchDirectPort(bytes = 4 * 1024 * 1024, rounds = 16): Promise<{ throughputMBps: number; roundTripMs: number }> {
  const target = await ensureEnginePort();
  const buffer = new Uint8Array(bytes);
  const started = performance.now();
  for (let index = 0; index < rounds; index += 1) {
    await new Promise<void>((resolve, reject) => {
      const id = `bench-${index}-${Math.random().toString(36).slice(2)}`;
      const timer = setTimeout(() => reject(new Error("bench timeout")), 20000);
      pending.set(id, {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject,
        timer,
      });
      const copy = buffer.slice();
      target.postMessage({ kind: "request", id, payload: copy }, [copy.buffer]);
    });
  }
  const seconds = (performance.now() - started) / 1000;
  return {
    throughputMBps: (bytes * rounds) / (1024 * 1024) / seconds,
    roundTripMs: (seconds * 1000) / rounds,
  };
}
