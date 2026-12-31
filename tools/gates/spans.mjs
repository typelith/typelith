// How long test files take on a hosted runner, from the times recorded in test-times.json.

/** Weights of test files from their recorded times; a file without a record weighs as the median of those with one. */
export function timeWeights(times) {
  const known = Object.values(times).toSorted((a, b) => a - b);
  const median = known[known.length >> 1] ?? 1;
  return file => times[file] ?? median;
}

const WORKERS = 4; // of a hosted runner

/** `groups` run one after the other, each `{ files, alone }`: the files of a group side by side, longest first, or one at a time when `alone`. */
export function spanOf(groups, weight) {
  return groups.reduce((total, { files, alone }) => {
    const workers = Array(alone ? 1 : WORKERS).fill(0);
    for (const file of files.toSorted((a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0))) workers[workers.indexOf(Math.min(...workers))] += weight(file);
    return total + Math.max(...workers);
  }, 0);
}
