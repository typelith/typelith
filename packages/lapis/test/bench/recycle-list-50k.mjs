// @lith-internals
// Benchmark: a 50,000-row <RecycleList> with estimated sizes, driven on the testing host.
// Each "frame" is one synchronous list transaction: a scroll step plus the ResizeObserver corrections it
// causes, a single row re-measurement, or a mid-list splice (100 insertions at row 25,000, 100 removals spread out). Prints JSON with per-operation p50/p95/p99/max
// (ms) and the 8.33 ms budget of a 120 Hz frame. Not a test: run `node test/bench/recycle-list-50k.mjs [--rows n]
// [--lanes n] [--group] [--log]` after
// `npm run build` (packages/lapis). Absolute numbers depend on the machine; compare before/after on one host.
import { RecycleList, Text, ref } from '../../dist/index.js';
import { renderTest } from '../../dist/testing.js';
import { Fragment } from '../../dist/jsx-runtime.js';
import { tracked } from '../../dist/signals/tracked.js';
import { PerformanceObserver } from 'node:perf_hooks';
import { parseArgs } from 'node:util';

const { values: options } = parseArgs({ options: { rows: { type: 'string' }, lanes: { type: 'string' }, group: { type: 'boolean' }, log: { type: 'boolean' } } });
const ROWS = Number(options.rows ?? 50000), BUDGET = 1000 / 120;
// --lanes n: masonry lanes; --group: sticky group headers every 50 rows (both take the general re-layout path on a splice).
const LANES = Number(options.lanes ?? 0), GROUP = options.group === true;
// --log keeps the testing host's operation log (the round-1/2 methodology); by default it is off (renderTest({ log: false })), so
// the numbers are the list's, not the harness's allocation and GC.
const LOG = options.log === true;
const percentile = (s, p) => s[Math.min(s.length - 1, Math.ceil(s.length * p) - 1)];
function stats(times) {
  const s = times.toSorted((a, b) => a - b);
  const r = v => +v.toFixed(4);
  return { n: s.length, p50: r(percentile(s, .5)), p95: r(percentile(s, .95)), p99: r(percentile(s, .99)), max: r(s.at(-1)), overBudget: s.filter(t => t > BUDGET).length };
}
// Every operation's [start, end), and the GC pauses seen meanwhile: a spike over budget is attributed to GC when a
// collection overlaps it (spikes.gc), otherwise it is reported as other work (spikes.other).
const spans = [], pauses = [];
const gc = new PerformanceObserver(list => { for (const e of list.getEntries()) pauses.push({ start: e.startTime, end: e.startTime + e.duration, kind: e.detail?.kind }); });
gc.observe({ entryTypes: ['gc'] });
function time(fn, op) { const t = performance.now(); fn(); const d = performance.now() - t; spans.push({ op, start: t, end: t + d, d }); return d; }

const items = tracked.Array(Array.from({ length: ROWS }, (_, id) => ({ id, kind: id % 3 })));
const list = ref();
const sizes = { scroll: { width: 400, height: 800 }, view: { width: 400, height: 44 } };
let app;
const mount = time(() => {
  app = renderTest(() => RecycleList({ each: items, by: x => x.id, itemType: x => x.kind, estimateSize: 40, overscan: 200, ref: list,
    ...(LANES > 0 ? { lanes: LANES } : {}), ...(GROUP ? { group: x => Math.floor(x.id / 50), header: key => Text({ children: 'g' + key }), stickyHeaders: true } : {}),
    children: item => Text({ get id() { return 'r' + item.value.id; }, children: Fragment({ get children() { return String(item.value.id); } }) }) }), { sizes, log: LOG });
});
const wrapper = node => node.element.host.element(node.element.parent);
// Warm up the JIT on a different region than the measured one.
for (let i = 0; i < 200; i++) { list.value.scrollToIndex(40000 + i); app.flushResize(); }
const scroll = [], measure = [], insert = [];
for (let i = 0; i < 1200; i++) scroll.push(time(() => { list.value.scrollToIndex(1000 + i * 2); app.flushResize(); }, 'scroll'));
for (let i = 0; i < 600; i++) {
  const texts = app.findAll(Text), target = wrapper(texts[texts.length >> 1]);
  measure.push(time(() => app.setSize(target, 400, 44 + (i % 9)), 'measure'));
}
for (let i = 0; i < 100; i++) insert.push(time(() => { items.splice(25000, 0, { id: ROWS + i, kind: i % 3 }); app.flushResize(); }, 'splice'));
for (let i = 0; i < 100; i++) insert.push(time(() => { items.splice(1000 + i * 400, 1); app.flushResize(); }, 'splice'));
app.dispose();
await new Promise(resolve => setTimeout(resolve, 50));
gc.disconnect();
// Per operation kind: over-budget spans with an overlapping GC pause (and its V8 kind: 1 minor, 2 major, 4 incremental, 8 weak
// callbacks), without one, and the GC time inside those spans.
const spikes = {};
for (const span of spans) if (span.d > BUDGET) {
  const row = spikes[span.op] ??= { gc: 0, other: 0, gcMsInside: 0, spanMs: 0, kinds: {} };
  const hit = pauses.filter(p => p.start < span.end && p.end > span.start);
  row.spanMs = +(row.spanMs + span.d).toFixed(2);
  if (hit.length) {
    row.gc++;
    for (const p of hit) { row.kinds[p.kind] = (row.kinds[p.kind] ?? 0) + 1; row.gcMsInside = +(row.gcMsInside + Math.min(p.end, span.end) - Math.max(p.start, span.start)).toFixed(2); }
  } else row.other++;
}
const gcMs = pauses.map(p => p.end - p.start).sort((a, b) => a - b);
const result = { rows: ROWS, lanes: LANES, grouped: GROUP, log: LOG, budgetMs: +BUDGET.toFixed(3), mountMs: +mount.toFixed(2), scroll: stats(scroll), measure: stats(measure), splice: stats(insert),
  spikes, gcPauses: gcMs.length ? { n: gcMs.length, p50: +percentile(gcMs, .5).toFixed(3), max: +gcMs.at(-1).toFixed(3) } : { n: 0 } };
console.log(JSON.stringify(result));
