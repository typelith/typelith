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
