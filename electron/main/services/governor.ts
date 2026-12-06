import os from "node:os";
import { RESOURCE_MODES } from "../../../shared/resource-modes";
import type { ResourceMode } from "../../../shared/resource-modes";

export type ThermalState = "nominal" | "fair" | "serious" | "critical";

export interface GovernorSignals {
  onBattery: boolean;
  batteryPct: number;
  thermal: ThermalState;
  freeMemMB: number;
  engineRssMB: number;
  suspended: boolean;
}

export interface GovernorDecision {
  effectiveMode: ResourceMode;
  dutyCyclePct: number;
  pauseReason: string | null;
  shrinkCaches: boolean;
  warning: string | null;
}

function stepDown(mode: ResourceMode): ResourceMode {
  if (mode === "max") return "balanced";
  return "eco";
}

export function evaluateGovernorPolicy(
  signals: GovernorSignals,
  requestedMode: ResourceMode,
  userOverrodeBattery: boolean,
): GovernorDecision {
  let effectiveMode: ResourceMode = requestedMode;
  let pauseReason: string | null = null;
  let shrinkCaches = false;
  let warning: string | null = null;

  if (signals.suspended) {
    pauseReason = "system suspended";
  } else if (signals.onBattery && signals.batteryPct < 20) {
    pauseReason = "battery below 20%";
    warning = "Jobs paused: battery below 20% on battery power.";
  } else if (signals.freeMemMB < 256) {
    pauseReason = "critical low memory";
    shrinkCaches = true;
    warning = "Jobs paused: critically low system memory.";
  }

  if (signals.onBattery && !userOverrodeBattery) {
    effectiveMode = "eco";
  }

  if (signals.thermal === "serious" || signals.thermal === "critical") {
    effectiveMode = stepDown(effectiveMode);
    warning = warning ?? `Thermal ${signals.thermal}: stepped down to ${effectiveMode}.`;
  }

  const profile = RESOURCE_MODES[effectiveMode];
  if (signals.freeMemMB < 512 || signals.engineRssMB > profile.engineRssMB) {
    shrinkCaches = true;
  }

  return {
    effectiveMode,
    dutyCyclePct: profile.dutyCyclePct,
    pauseReason,
    shrinkCaches,
    warning,
  };
}

export async function dutyCycleThrottle(frameDurationMs: number, dutyCyclePct: number): Promise<void> {
  if (dutyCyclePct >= 100 || frameDurationMs <= 0) return;
  const ratio = Math.max(10, dutyCyclePct) / 100;
  const targetTotal = frameDurationMs / ratio;
  const sleepMs = Math.min(2000, Math.max(0, targetTotal - frameDurationMs));
  if (sleepMs >= 2) {
    await new Promise((resolve) => setTimeout(resolve, sleepMs));
  }
}

export function sampleSystemSignals(engineRssMB = 0, partial?: Partial<GovernorSignals>): GovernorSignals {
  return {
    onBattery: partial?.onBattery ?? false,
    batteryPct: partial?.batteryPct ?? 100,
    thermal: partial?.thermal ?? "nominal",
    freeMemMB: partial?.freeMemMB ?? Math.round(os.freemem() / 1048576),
    engineRssMB,
    suspended: partial?.suspended ?? false,
  };
}
