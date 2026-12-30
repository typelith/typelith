// How many cores of the machine a suite gets while it runs (tools/lib/joblock.mjs). What is special about one stands in its row:
//   cores  it keeps only a few busy at any budget; a wider lease would only make the others of the machine wait
//   lease  "quiet": nothing else may run, which drains the whole machine and holds back every later request, so only for a suite
//          that measures time. "own": the script asks for its lease itself, after it has seen that it can run
import { admit } from "../lib/joblock.mjs";

/** The request for `suite`, whose run may use `budget` cores; undefined when it asks for itself. */
export function leaseOf(suite, budget) {
  if (suite.lease === "own") return undefined;
  const quiet = suite.lease === "quiet";
  // each test file is a process with one job
  if (suite.tests && !suite.body) return { workers: budget, quiet };
  return { threads: Math.min(budget, suite.when === "check" ? 4 : suite.cores ?? budget), quiet };
}

export function admitGateStep(suite, budget) {
  const request = leaseOf(suite, budget);
  return request ? admit(request) : { threads: budget, release() {} };
}
