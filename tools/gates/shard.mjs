// `--shard i/n`: a step that one machine would run too long is split over n machines. Every item is in exactly one shard, and
// each machine finds the same split from the same committed inputs.

export function parseShard(text) {
  const [, index, count] = /^([1-9]\d*)\/([1-9]\d*)$/.exec(text ?? "") ?? [];
  return index !== undefined && Number(index) <= Number(count) ? { index: Number(index), count: Number(count) } : undefined;
}

/** The items of one shard, in their order. The heaviest are dealt first, each to the lightest shard so far. */
export function shardOf(items, weight, { index, count }) {
  const loads = Array(count).fill(0), mine = new Set();
  for (const item of items.toSorted((a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0))) {
    const to = loads.indexOf(Math.min(...loads));
    loads[to] += weight(item);
    if (to === index - 1) mine.add(item);
  }
  return items.filter(item => mine.has(item));
}

/** Weights of test files from their recorded times; a file without a record weighs as the median of those with one. */
export function timeWeights(times) {
  const known = Object.values(times).toSorted((a, b) => a - b);
  const median = known[known.length >> 1] ?? 1;
  return file => times[file] ?? median;
}

// The workers of a hosted runner. The split counts on these, not on what this machine has, so that every machine finds the same one.
const WORKERS = 4;

/**
 * The test files of one shard of the step node-tests. `groups` run one after the other, each `{ files, alone }`: the files of a
 * group run side by side, longest first, or one at a time when `alone`. A shard's sum of times says little about how long it
 * runs, so the split by weight is only the start: a file leaves the shard that is expected to run longest, or changes places
 * with one of another, as long as that makes both shorter than that shard was.
 */
export function shardGroups(groups, weight, { index, count }) {
  const longest = (a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0);
  const groupOf = new Map(groups.flatMap((group, i) => group.files.map(file => [file, i])));
  const files = [...groupOf.keys()];
  const time = shard => {
    const free = groups.map(group => Array(group.alone ? 1 : WORKERS).fill(0));
    for (const file of shard.toSorted(longest)) {
      const workers = free[groupOf.get(file)];
      workers[workers.indexOf(Math.min(...workers))] += weight(file);
    }
    return free.reduce((total, workers) => total + Math.max(...workers), 0);
  };
  const shards = Array.from({ length: count }, (_, i) => shardOf(files, weight, { index: i + 1, count }).sort(longest));
  const times = shards.map(time);
  const improve = () => {
    const from = times.indexOf(Math.max(...times));
    for (const file of shards[from]) {
      for (const [to, other] of shards.entries()) {
        if (to === from) continue;
        for (const back of [undefined, ...other]) {
          const left = shards[from].filter(f => f !== file), right = [...other.filter(f => f !== back), file];
          if (back !== undefined) left.push(back);
          const a = time(left), b = time(right);
          // strictly shorter than the longest was, so the search ends
          if (Math.max(a, b) > times[from] - 1e-6) continue;
          [shards[from], shards[to], times[from], times[to]] = [left.sort(longest), right.sort(longest), a, b];
          return true;
        }
      }
    }
    return false;
  };
  while (improve());
  return shards[index - 1];
}
