import { AppError, toEnvelope } from "../../shared/app-error";
import type { EngineInitConfig } from "../../shared/engine-protocol";
import { ENGINE_PROTOCOL_VERSION, engineRequestSchema } from "../../shared/engine-protocol";
import { createEngineLogger, setEngineLogLevel } from "./logger";
import { registerMediaMethods } from "./media";
import { registerRenderMethods } from "./render";
import { applyResourceMode, registerSegMethods } from "./seg";
import type { ResourceMode } from "./infer/types";

const log = createEngineLogger("engine");
const controllers = new Map<string, AbortController>();
const methods = new Map<string, (params: unknown, signal: AbortSignal, requestId?: string) => Promise<unknown>>();
let init: EngineInitConfig | null = null;
const directPorts = new Set<Electron.MessagePortMain>();
let lastPortActivityAt = 0;

function reply(message: unknown): void {
  process.parentPort?.postMessage(message);
}

methods.set("ping", async () => ({
  pong: Date.now(),
  lastPortActivityAt,
  activePorts: directPorts.size,
}));
methods.set("init", async (params) => {
  init = params as EngineInitConfig;
  setEngineLogLevel(init.logLevel);
  return { initialized: true };
});
methods.set("echo", async (params) => params);
methods.set("engine:configure", async (params) => {
  const mode = (params as { resourceMode?: ResourceMode } | undefined)?.resourceMode ?? "balanced";
  if (init) init.resourceMode = mode;
  applyResourceMode(mode);
  return { resourceMode: mode };
});
methods.set("delay", async (params, signal) => {
  const ms = Number((params as { ms?: number } | undefined)?.ms ?? 100);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new AppError("E_CANCELED", "delay canceled", false));
      },
      { once: true },
    );
  });
  return { ok: true };
});
methods.set("shutdown", async () => {
  setTimeout(() => process.exit(0), 10);
  return { stopping: true };
});

registerMediaMethods(methods, () => init);
registerSegMethods(methods, () => init);
registerRenderMethods(methods, () => init);

async function handleMessage(raw: unknown): Promise<void> {
  const parsed = engineRequestSchema.safeParse(raw);
  if (!parsed.success) {
    log.warn("invalid engine message", { reason: parsed.error.issues[0]?.message });
    return;
  }
  const request = parsed.data;
  const controller = new AbortController();
  controllers.set(request.id, controller);
  const handler = methods.get(request.method);
  if (!handler) {
    reply({
      v: ENGINE_PROTOCOL_VERSION,
      kind: "response",
      id: request.id,
      ok: false,
      error: { code: "E_ENGINE", message: `unknown method ${request.method}`, retryable: false },
    });
    return;
  }
  try {
    const result = await handler(request.params, controller.signal, request.id);
    reply({ v: ENGINE_PROTOCOL_VERSION, kind: "response", id: request.id, ok: true, result });
  } catch (error) {
    if (error instanceof AppError) log.warn("request failed", { method: request.method, code: error.code });
    reply({ v: ENGINE_PROTOCOL_VERSION, kind: "response", id: request.id, ok: false, error: toEnvelope(error) });
  } finally {
    controllers.delete(request.id);
  }
}

process.parentPort?.on("message", (event) => {
  const data = event.data as { kind?: string; id?: string } | undefined;
  if (data?.kind === "port" && event.ports[0]) {
    const port = event.ports[0];
    directPorts.add(port);
    port.on("message", (portEvent) => {
      const message = portEvent.data as { kind?: string; id?: string; method?: string; payload?: unknown };
      if (message.kind !== "request" || !message.id) return;
      lastPortActivityAt = Date.now();
      const targetMethod = message.method && methods.has(message.method) ? message.method : "echo";
      void methods
        .get(targetMethod)?.(message.payload, new AbortController().signal, message.id)
        .then(
          (result) => port.postMessage({ kind: "response", id: message.id, ok: true, result }),
          (error: unknown) => port.postMessage({ kind: "response", id: message.id, ok: false, error: toEnvelope(error) }),
        );
    });
    port.on("close", () => directPorts.delete(port));
    port.start();
    return;
  }
  if (data?.kind === "cancel" && data.id) {
    controllers.get(data.id)?.abort();
    return;
  }
  if (data?.kind === "request") void handleMessage(event.data);
});

process.on("uncaughtException", (error) => {
  log.error("uncaught exception", { message: error.message, stack: error.stack });
  reply({
    v: ENGINE_PROTOCOL_VERSION,
    kind: "event",
    method: "fatal",
    params: { message: error.message },
  });
});

process.on("unhandledRejection", (reason) => {
  log.error("unhandled rejection", { message: String(reason) });
});

