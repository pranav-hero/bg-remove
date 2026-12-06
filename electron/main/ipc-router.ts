import type { IpcMainInvokeEvent } from "electron";
import type { z } from "zod";
import type { IpcFailure, IpcResult } from "../../shared/ipc-contracts";
import { AppError, toEnvelope } from "../../shared/app-error";

export type Handler<In, Out> = (input: In, event: IpcMainInvokeEvent) => Promise<Out> | Out;

interface Entry {
  input: z.ZodType;
  output: z.ZodType;
  handler: Handler<unknown, unknown>;
}

export class IpcRouter {
  private readonly entries = new Map<string, Entry>();

  register<In, Out>(channel: string, input: z.ZodType, output: z.ZodType, handler: Handler<In, Out>): void {
    if (this.entries.has(channel)) {
      throw new AppError("E_VALIDATION", `duplicate channel ${channel}`);
    }
    this.entries.set(channel, {
      input,
      output,
      handler: handler as Handler<unknown, unknown>,
    });
  }

  has(channel: string): boolean {
    return this.entries.has(channel);
  }

  async invoke(channel: string, rawInput: unknown, event: IpcMainInvokeEvent): Promise<IpcResult<unknown>> {
    const entry = this.entries.get(channel);
    if (!entry) {
      return failure(new AppError("E_VALIDATION", `unknown channel ${channel}`));
    }

    const input = entry.input.safeParse(rawInput);
    if (!input.success) {
      return failure(new AppError("E_VALIDATION", input.error.issues[0]?.message ?? "invalid input"));
    }

    try {
      const result = await entry.handler(input.data, event);
      const output = entry.output.safeParse(result);
      if (!output.success) {
        return failure(new AppError("E_VALIDATION", `invalid response for ${channel}`));
      }
      return { ok: true, data: output.data };
    } catch (error) {
      return failure(error);
    }
  }
}

function failure(error: unknown): IpcFailure {
  return { ok: false, error: toEnvelope(error) };
}
