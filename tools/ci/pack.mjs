// Which jobs a run has: those that the rows of the catalogue name, without what the run does not take. The seconds that suites took
// before (tools/gates/test-times.json) decide only which short jobs share a machine.
import { spanOf, timeWeights } from "../gates/spans.mjs";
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
 * The jobs of `work`, `{ id, job, seconds, needs }` in the order of the catalogue: `{ name, needs, runs, minutes }`. A name says what is in
 * the job, never which part of a larger one it is. With `together`, names with the jobs of the rows that they stand for, those are the
 * jobs; else a job goes to the first one before it that it fills to no more than `fill` seconds, and the name says both. `minutes` is missing
 * where a suite was never recorded.
 */
export function pack(work, { fill, together }) {
  const machines = [];
  for (const [name, items] of Map.groupBy(work, ({ job }) => job)) {
    if (together) {
      const [whole] = Object.entries(together).find(([, jobs]) => jobs.includes(name)) ?? [];
      if (!whole) throw Error(`no job of TOGETHER (tools/gates/catalogue.mjs) has "${name}"`);
      const with_ = machines.find(({ names }) => names[0] === whole);
      if (with_) with_.items.push(...items); else machines.push({ names: [whole], items: [...items] });
      continue;
    }
    // of a suite without a record nobody knows whether its job is short
    const with_ = known(items) && machines.find(other => known(other.items) && total(other.items) + total(items) <= fill);
    if (with_) { with_.names.push(name); with_.items.push(...items); } else machines.push({ names: [name], items: [...items] });
  }
  return machines.map(({ names, items }) => ({ name: names.join(", "), needs: [...new Set(items.flatMap(({ needs }) => needs))].sort(), runs: items.map(({ id }) => id),
    ...known(items) && { minutes: Math.max(1, Math.round(total(items) / 60)) } }));
}
