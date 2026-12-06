import { describe, expect, it } from "vitest";
import type { IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import { IpcRouter } from "../../electron/main/ipc-router";
import { AppError } from "../../shared/app-error";
import { assertTrustedSender } from "../../electron/main/security";

const event = { senderFrame: { url: "app://bundle/index.html" } } as unknown as IpcMainInvokeEvent;

function makeRouter() {
  const router = new IpcRouter();
  router.register("demo:echo", z.object({ value: z.number() }), z.object({ value: z.number() }), (input: { value: number }) => ({
    value: input.value * 2,
  }));
  router.register("demo:throws", z.object({}), z.object({}), () => {
    throw new AppError("E_ENGINE", "engine down", true);
  });
  router.register("demo:badOutput", z.object({}), z.object({ value: z.number() }), () => ({}) as never);
  return router;
}

describe("ipc router", () => {
  it("returns validated output", async () => {
    const result = await makeRouter().invoke("demo:echo", { value: 2 }, event);
    expect(result).toEqual({ ok: true, data: { value: 4 } });
  });

  it("rejects schema violations", async () => {
    const result = await makeRouter().invoke("demo:echo", { value: "x" }, event);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("E_VALIDATION");
  });

  it("rejects unknown channels", async () => {
    const result = await makeRouter().invoke("demo:missing", {}, event);
    expect(result).toEqual({ ok: false, error: { code: "E_VALIDATION", message: "unknown channel demo:missing", retryable: false } });
  });

  it("maps thrown app errors to the envelope", async () => {
    const result = await makeRouter().invoke("demo:throws", {}, event);
    expect(result).toEqual({ ok: false, error: { code: "E_ENGINE", message: "engine down", retryable: true } });
  });

  it("rejects invalid handler output", async () => {
    const result = await makeRouter().invoke("demo:badOutput", {}, event);
    expect(result.ok).toBe(false);
  });

  it("checks sender origin", () => {
    expect(() => assertTrustedSender("app://bundle/index.html")).not.toThrow();
    expect(() => assertTrustedSender("https://evil.example")).toThrow(AppError);
  });
});
