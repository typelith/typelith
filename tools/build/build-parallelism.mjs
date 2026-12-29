// A single-thread build disables the driver pool. Reserve room for LLVM
// within each release build, then divide any spare cores among the cases.
export function buildParallelism(count, budget, { jobs, buildJobs, release }) {
  if (!Number.isSafeInteger(budget) || budget < 1) throw new Error("invalid build budget");
  const perBuild = buildJobs ?? (release ? 2 : 1);
  const automatic = Math.min(8, Math.max(1, Math.floor(budget / perBuild)));
  const workers = Math.min(count, budget, jobs ?? automatic);
  const share = Math.floor(budget / workers);
  return { workers, threads: Math.min(buildJobs ?? share, share) };
}
