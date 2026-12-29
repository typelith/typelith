// Single source of truth for how tools/gates.mjs admits each gate step into tools/lib/joblock.mjs.
// Quiet leases drain the entire build host and block all later admissions, so only steps
// with a genuine machine-wide measurement requirement may request quiet:
//   - warm-check (daily): the median time of a check that a running `lith dev` answers, 5 ms. The mr tier counts the work
//     of the same check instead (inspector-e2e).
//   - not formal-lean: it judges its cold lake build on process-tree CPU time via formal/budget.mjs ("A PASS is trusted
//     under load"; over-budget under load exits NOT-RUN, never PASS). Not node-tests: it measures in-process perf via
//     process.cpuUsage() while running watch --run E2E suites serially within its disjoint taskset-pinned lease CPUs.
//   - instruction-ratchet: self-admitted by tools/bench.mjs --ratchet AFTER prerequisite checks
//     (PMU instructions:u).
import { admit } from "../lib/joblock.mjs";

export const QUIET_GATE_STEPS = Object.freeze(new Set(["warm-check"]));
export const SELF_ADMITTED_GATE_STEPS = Object.freeze(new Set(["instruction-ratchet"]));
// Steps that keep only a few cores busy at any budget: a full-width lease would only make the other gate lanes of the host wait.
const NARROW_GATE_STEPS = { "std-corpus": 4, "cache-verify-canary": 4, "inspector-e2e": 8, "linux-real": 4 };

export function stepAdmission(name, { budget, light = false }) {
  if (SELF_ADMITTED_GATE_STEPS.has(name)) return { selfAdmitted: true, quiet: false };
  const quiet = QUIET_GATE_STEPS.has(name);
  if (name === "node-tests") return { selfAdmitted: false, workers: budget, quiet: false };
  const threads = Math.min(budget, light ? 4 : NARROW_GATE_STEPS[name] ?? budget);
  return { selfAdmitted: false, threads, quiet };
}

export function admitGateStep(name, opts) {
  const plan = stepAdmission(name, opts);
  if (plan.selfAdmitted) return { release() {} };
  return plan.workers !== undefined
    ? admit({ workers: plan.workers, quiet: plan.quiet })
    : admit({ threads: plan.threads, quiet: plan.quiet });
}
