import assert from "node:assert/strict";
import type { LatencyBudget, QuiescentBudget, TelemetrySnapshot } from "./types.ts";

// Percent units, e.g. 95 for P95.
export function percentile(samples: readonly number[], p: number): number {
  assert(samples.length && samples.every(Number.isFinite), "expected finite samples");
  assert(p > 0 && p <= 100, "percentile outside (0,100]");
  return [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * p / 100) - 1]!;
}

export function assertHitchRatio(msPerSec: number, intervalsOver34Ms: number, limit = 5) {
  assert(msPerSec >= 0 && msPerSec < limit, `hitchMsPerSec=${msPerSec} must be < ${limit}`);
  assert.equal(intervalsOver34Ms, 0, "intervalsOver34Ms");
}

type Delta = Pick<TelemetrySnapshot, "framesPresented" | "drawablesAcquired" | "drawableAttempts" |
  "inspectPollFull" | "cpuPercent">;

export function assertQuiescentBudget(delta: Delta, budget: QuiescentBudget = {}) {
  const details = JSON.stringify(delta);
  for (const [key, limit] of Object.entries({
    framesPresented: budget.maxFrames ?? 0, drawablesAcquired: budget.maxDrawables ?? 0,
    drawableAttempts: budget.maxDrawables ?? 0, inspectPollFull: 0,
  })) {
    const n = delta[key as keyof Delta];
    assert(Number.isSafeInteger(n) && n >= 0 && n <= limit, `${key} must be <= ${limit} ${details}`);
  }
  if (budget.maxCpuPercent !== undefined)
    assert(delta.cpuPercent >= 0 && delta.cpuPercent < budget.maxCpuPercent,
      `cpuPercent must be < ${budget.maxCpuPercent} ${details}`);
}

export function assertLatencyBudgetCheck(s: TelemetrySnapshot, b: LatencyBudget) {
  try {
    if (b.clickToPresentP95Ms !== undefined || b.clickToPresentMaxMs !== undefined)
      assert(s.sampleCount > 0, "no latency samples");
    if (b.maxHitchMsPerSec !== undefined) assert(s.framesPresented >= 2, "no presentation intervals");
    assert.equal(s.telemetryOverflows, 0, "telemetryOverflows");
    const metrics = {
      clickToPresentP95Ms: s.eventLatencyP95Ms, clickToPresentMaxMs: s.eventLatencyMaxMs,
      t1FrameP95Ms: s.t1FrameP95Ms, t1FrameP99Ms: s.t1FrameP99Ms,
      t0FrameP95Ms: s.t0FrameP95Ms, t0FrameP99Ms: s.t0FrameP99Ms,
    };
    for (const k of Object.keys(metrics) as (keyof typeof metrics)[]) {
      const limit = b[k];
      if (limit !== undefined) assert(metrics[k] > 0 && metrics[k] <= limit, `${k}=${metrics[k]} exceeds ${limit}`);
    }
    if (b.maxHitchMsPerSec !== undefined) assertHitchRatio(s.hitchMsPerSec, s.intervalsOver34Ms, b.maxHitchMsPerSec);
  } catch (cause) {
    throw new Error(`${cause} worstStageBreakdown=${JSON.stringify(s.worstStageBreakdown)} telemetry=${JSON.stringify(s)}`, { cause });
  }
}
