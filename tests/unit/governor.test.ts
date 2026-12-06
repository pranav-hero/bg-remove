import { describe, expect, it } from "vitest";
import { RESOURCE_MODES } from "../../shared/resource-modes";
import { dutyCycleThrottle, evaluateGovernorPolicy } from "../../electron/main/services/governor";

describe("resource governor", () => {
  it("evaluates battery, thermal, memory, and suspend policies accurately", () => {
    const base = { onBattery: false, batteryPct: 80, thermal: "nominal" as const, freeMemMB: 2048, engineRssMB: 500, suspended: false };

    expect(evaluateGovernorPolicy(base, "balanced", false).effectiveMode).toBe("balanced");

    const onBat = evaluateGovernorPolicy({ ...base, onBattery: true }, "balanced", false);
    expect(onBat.effectiveMode).toBe("eco");
    expect(onBat.dutyCyclePct).toBe(50);

    const override = evaluateGovernorPolicy({ ...base, onBattery: true }, "max", true);
    expect(override.effectiveMode).toBe("max");

    const lowBat = evaluateGovernorPolicy({ ...base, onBattery: true, batteryPct: 15 }, "balanced", true);
    expect(lowBat.pauseReason).toBe("battery below 20%");

    const thermal = evaluateGovernorPolicy({ ...base, thermal: "serious" }, "max", false);
    expect(thermal.effectiveMode).toBe("balanced");

    const lowMem = evaluateGovernorPolicy({ ...base, freeMemMB: 200 }, "balanced", false);
    expect(lowMem.pauseReason).toBe("critical low memory");
    expect(lowMem.shrinkCaches).toBe(true);

    const recovered = evaluateGovernorPolicy({ ...base, freeMemMB: 1500 }, "balanced", false);
    expect(recovered.pauseReason).toBeNull();

    const suspended = evaluateGovernorPolicy({ ...base, suspended: true }, "balanced", false);
    expect(suspended.pauseReason).toBe("system suspended");

    expect(RESOURCE_MODES.eco.embeddingCacheMB).toBe(128);
    expect(RESOURCE_MODES.balanced.embeddingCacheMB).toBe(256);
    expect(RESOURCE_MODES.max.embeddingCacheMB).toBe(512);
  });

  it("throttles duty cycle cleanly", async () => {
    const t0 = performance.now();
    await dutyCycleThrottle(20, 50);
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeGreaterThanOrEqual(15);
  });
});
