// Some references need Node flags the lith build and the lith binary must never see (an --import hook that
// shims lith:crypto, --experimental-eventsource). The caller passes them in LITH_REF_NODE_OPTIONS; they become
// NODE_OPTIONS only for the duration of one synchronous Node reference child and are restored right after.
export function withReferenceNodeOptions(fn, env = process.env) {
  const extra = env.LITH_REF_NODE_OPTIONS;
  if (!extra) return fn();
  const saved = env.NODE_OPTIONS;
  env.NODE_OPTIONS = ((saved ?? "") + " " + extra).trim();
  try { return fn(); } finally {
    if (saved === undefined) delete env.NODE_OPTIONS;
    else env.NODE_OPTIONS = saved;
  }
}
