// corpus-run --bench: the awfy programs of the corpus each run only 10–60 ms, and jitter of process startup and std initialization swamps differences between MIR passes.
// Bench mode keeps the program source as is and appends a loop that calls the program's own `bench.innerBenchmarkLoop(inner)` repeatedly by the table below
// (inner is a value already in the program that verifyResult knows), bringing one run to seconds; the loop prints nothing (a failed verification throws Error and changes the exit code), so output is still compared
// byte for byte with .expected and expected files stay unchanged. Repeat count = reps × --bench-scale. dev and release compile the same bench source.

/** program name (relative to tests/trace) → { inner, reps }: reps is set so one run takes about 1–2 s on the build machine (linux-x64, dev mode);
 *  on a Mac the same repeat count is an order of magnitude slower, use about --bench-scale 0.05. */
export const BENCH_PROGRAMS = new Map([
  ["awfy/bounce", { inner: 3, reps: 5000 }],
  ["awfy/list", { inner: 5, reps: 800 }],
  ["awfy/mandelbrot", { inner: 500, reps: 30 }],
  ["awfy/nbody", { inner: 250000, reps: 9 }],
  ["awfy/permute", { inner: 5, reps: 700 }],
  ["awfy/queens", { inner: 5, reps: 1100 }],
  ["awfy/sieve", { inner: 5, reps: 1300 }],
  ["awfy/towers", { inner: 3, reps: 800 }],
]);

/** bench source: the original program + the repeat loop at the end (`bench` is the top-level benchmark object of awfy programs). */
export function benchSource(source, spec, scale) {
  const reps = Math.max(1, Math.round(spec.reps * scale));
  return `${source}
// ---- corpus-run --bench (tools/corpus/bench.mjs) ----
for (let benchRep = 0; benchRep < ${reps}; benchRep += 1) {
  if (!bench.innerBenchmarkLoop(${spec.inner})) throw new Error("bench: verifyResult failed");
}
`;
}

export { median } from "../lib/stats.mjs";
