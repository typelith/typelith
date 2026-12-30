// Puts the suites that a run has chosen on machines, by the seconds they took before (tools/gates/test-times.json). How many jobs
// there are follows from the amount of work; the same commit always gives the same jobs.
import { spanOf, timeWeights } from "../gates/shard.mjs";
import { groupsOf } from "../gates/test-files.mjs";

/** An area with less work than this share of a job joins another one. */
const SMALL = 1 / 2;

/** How long each of `steps` takes on a machine of four cores: `{ id, files, all }`, with `files` the test files that were chosen of `all`. */
export function secondsOf({ id, files, all }, times, suites) {
  const known = suites.filter(other => other.id in times).map(other => times[other.id]).toSorted((a, b) => a - b), whole = times[id] ?? known[known.length >> 1] ?? 60;
  if (!files || files.length === all.length) return whole;
  const weight = timeWeights(times);
  return Math.min(whole, whole * spanOf(groupsOf(files), weight) / spanOf(groupsOf(all), weight));
}

const areaOf = ({ id }) => id.split("/")[0];
const listed = names => names.length < 2 ? names.join() : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/**
 * Jobs of about `target` seconds from `work`, `{ id, seconds, splits, needs }` in the order the suites run in: `{ name, needs, runs, minutes }`,
 * the longest first. Suites of an area stay together, and one that can be split fills up what the others leave.
 */
export function pack(work, target) {
  const total = items => items.reduce((sum, { seconds }) => sum + seconds, 0), count = items => Math.max(1, Math.ceil(total(items) / target));
  let areas = [...Map.groupBy(work, areaOf)].map(([area, items]) => ({ names: [area], items }));
  // a small area joins the smallest one that it makes no longer by a job
  for (const small of areas.toSorted((a, b) => total(a.items) - total(b.items))) {
    if (total(small.items) >= target * SMALL) continue;
    const to = areas.filter(other => other !== small && count([...other.items, ...small.items]) <= count(other.items)).sort((a, b) => total(a.items) - total(b.items))[0];
    if (!to) continue;
    to.names.push(...small.names);
    to.items.push(...small.items);
    areas = areas.filter(area => area !== small);
  }
  const order = new Map(work.map(({ id }, i) => [id, i]));
  return areas.flatMap(({ names, items }) => {
    const bins = Array.from({ length: count(items) }, () => ({ seconds: 0, runs: [], needs: new Set() }));
    const put = (bin, { id, seconds, needs }, shard = "", parts = 1) => {
      bin.seconds += seconds / parts;
      bin.runs.push({ id, shard });
      for (const need of needs) bin.needs.add(need);
    };
    const longest = (a, b) => b.seconds - a.seconds || order.get(a.id) - order.get(b.id), lightest = () => bins.toSorted((a, b) => a.seconds - b.seconds);
    for (const item of items.filter(({ splits }) => !splits).sort(longest)) put(lightest()[0], item);
    for (const item of items.filter(({ splits }) => splits).sort(longest)) {
      // the fewest equal parts with which the longest job is hardly longer than with more of them
      const free = lightest(), after = parts => Math.max(...free.map((bin, i) => bin.seconds + (i < parts ? item.seconds / parts : 0)));
      const best = Math.min(...free.map((_, i) => after(i + 1))), parts = free.findIndex((_, i) => after(i + 1) <= best * 1.05) + 1;
      for (let i = 0; i < parts; i++) put(free[i], item, parts > 1 ? `${i + 1}/${parts}` : "", parts);
    }
    const name = listed(names.sort((a, b) => order.get(items.find(item => areaOf(item) === a).id) - order.get(items.find(item => areaOf(item) === b).id)));
    return bins.filter(({ runs }) => runs.length).sort((a, b) => b.seconds - a.seconds).map((bin, i, all) => ({
      name: all.length > 1 ? `${name} ${i + 1}/${all.length}` : name, needs: [...bin.needs].sort(), runs: bin.runs.sort((a, b) => order.get(a.id) - order.get(b.id)), minutes: Math.max(1, Math.round(bin.seconds / 60)),
    }));
  }).sort((a, b) => b.minutes - a.minutes);
}
