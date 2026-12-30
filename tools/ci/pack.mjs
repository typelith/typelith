// Which jobs a run has: those that the rows of the catalogue name, without what the run does not take. The seconds that suites took
// before (tools/gates/test-times.json) decide only which short jobs share a machine, and what is too long for one.
import { spanOf, timeWeights } from "../gates/shard.mjs";
import { groupsOf } from "../gates/test-files.mjs";

/** How long each of `steps` takes on a machine of four cores: `{ id, files, all }`, with `files` the test files that were chosen of `all`.
 *  Undefined when it was never recorded. */
export function secondsOf({ id, files, all }, times) {
  const whole = times[id];
  if (whole === undefined || !files || files.length === all.length) return whole;
  const weight = timeWeights(times);
  return Math.min(whole, whole * spanOf(groupsOf(files), weight) / spanOf(groupsOf(all), weight));
}

const total = items => items.reduce((sum, { seconds = 0 }) => sum + seconds, 0), known = items => items.every(({ seconds }) => seconds !== undefined);

/**
 * The jobs of `work`, `{ id, job, seconds, splits, needs }` in the order of the catalogue: `{ name, needs, runs, minutes }`. A job goes to
 * the first one before it that it fills to no more than `fill` seconds, and the name says both. A job of more than `limit` is cut. `minutes` is
 * missing where a suite was never recorded.
 */
export function pack(work, { fill, limit = Infinity }) {
  const machines = [];
  for (const [name, items] of Map.groupBy(work, ({ job }) => job)) {
    // of a suite without a record nobody knows whether its job is short
    const with_ = known(items) && machines.find(other => known(other.items) && total(other.items) + total(items) <= fill);
    if (with_) { with_.names.push(name); with_.items.push(...items); } else machines.push({ names: [name], items: [...items] });
  }
  return machines.flatMap(({ names, items }) => {
    const name = names.join(", "), count = Math.ceil(total(items) / limit) || 1;
    const job = (name, runs, seconds) => ({ name, needs: [...new Set(items.filter(({ id }) => runs.some(run => run.id === id)).flatMap(({ needs }) => needs))].sort(), runs, ...known(items) && { minutes: Math.max(1, Math.round(seconds / 60)) } });
    if (count === 1) return [job(name, items.map(({ id }) => ({ id, shard: "" })), total(items))];
    // what cannot be split goes to the shortest part, and each part gets its share of the rest
    const parts = Array.from({ length: count }, () => ({ runs: [], seconds: 0 })), rest = items.filter(({ splits }) => splits);
    for (const { id, seconds = 0 } of items.filter(({ splits }) => !splits)) {
      const part = parts.toSorted((a, b) => a.seconds - b.seconds)[0];
      part.runs.push({ id, shard: "" });
      part.seconds += seconds;
    }
    parts.forEach((part, i) => part.runs.push(...rest.map(({ id }) => ({ id, shard: `${i + 1}/${count}` }))));
    return parts.filter(({ runs }) => runs.length).map(({ runs, seconds }, i, all) => job(all.length > 1 ? `${name} ${i + 1}/${all.length}` : name, runs, seconds + total(rest) / count));
  });
}
