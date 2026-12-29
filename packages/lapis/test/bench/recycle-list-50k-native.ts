// Native (AOT) benchmark: a 50,000-row <RecycleList> with estimated sizes, compiled by lith and run
// headless on the native Lapis host (LITH_UI_RENDERER=reference). Mirrors test/bench/recycle-list-50k.mjs:
// 200 warm-up scrolls, 1200 measured scroll+measure frames, 600 single-row re-measurements, 100 mid-list
// splice insertions (at row 25,000), and 100 spread-out splice removals. Reports per-operation p50/p95/p99/max
// (ms) against the 8.33 ms (120 Hz) budget, plus compositor frame timings and ResizeObserver sanity checks.
import * as proc from 'lith:process';
import { RecycleList, Text, ref } from '../../src/index.js';
import { Fragment } from '../../src/jsx-runtime.js';
import { nativeNode } from '../../src/native.js';
import { tracked } from '../../src/signals/tracked.js';
import type { ReadonlySignal } from '../../src/signals/index.js';
import type { VirtualListElement } from '../../src/dom/dom-types.js';
import * as Host from '../../src/host/testing/probe.js';

interface Row {
  id: number;
  kind: number;
}

interface Stats {
  n: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  overBudget: number;
}

// Arguments: [--rows n] [--lanes n] [--group]
function option(name: string, fallback: number): number {
  const at = proc.argv.indexOf(name);
  return at < 0 ? fallback : Number(proc.argv[at + 1]);
}
const ROWS = option('--rows', 50000);
const LANES = option('--lanes', 0);
const GROUP = proc.argv.includes('--group');
const BUDGET = 1000 / 120;
// Style property 1 = height, unit 1 = px (packages/lapis/src/host/native/session.ts).
const STYLE_HEIGHT = 1;
const UNIT_PX = 1;

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function percentile(sorted: readonly number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1);
  return sorted[idx < 0 ? 0 : idx]!;
}

function stats(times: readonly number[]): Stats {
  if (times.length === 0) return { n: 0, p50: 0, p95: 0, p99: 0, max: 0, overBudget: 0 };
  const s = times.slice().sort((a, b) => a - b);
  let over = 0;
  for (let i = 0; i < s.length; i++) if (s[i]! > BUDGET) over++;
  return {
    n: s.length,
    p50: round4(percentile(s, 0.5)),
    p95: round4(percentile(s, 0.95)),
    p99: round4(percentile(s, 0.99)),
    max: round4(s[s.length - 1]!),
    overBudget: over,
  };
}

function rowView(item: ReadonlySignal<Row>) {
  return Text({
    style: { height: 44 },
    get id() { return 'r' + String(item.value.id); },
    children: Fragment({ get children() { return String(item.value.id); } }),
  });
}

function middleRowText(content: number): number {
  const rows: number[] = [];
  for (let n = Host.firstChildOf(content); n !== 0; n = Host.nextSiblingOf(n)) {
    const child = Host.firstChildOf(n);
    if (child !== 0 && Host.kindOf(child) === 2) rows.push(child);
  }
  if (rows.length === 0) throw new Error('recycle-list-50k-native: no mounted row text nodes');
  return rows[rows.length >> 1]!;
}

function run(): void {
  const initial: Row[] = [];
  for (let id = 0; id < ROWS; id++) initial.push({ id, kind: id % 3 });
  const items = tracked.Array<Row>(initial);
  const list = ref<VirtualListElement>();

  const tMount0 = performance.now();
  const app = Host.renderNativeTest(() => {
    if (LANES > 0) {
      return RecycleList<Row>({
        each: items,
        by: x => x.id,
        itemType: x => x.kind,
        estimateSize: 40,
        overscan: 200,
        lanes: LANES,
        ref: list,
        style: { width: 400, height: 800 },
        children: rowView,
      });
    }
    if (GROUP) {
      return RecycleList<Row>({
        each: items,
        by: x => x.id,
        itemType: x => x.kind,
        estimateSize: 40,
        overscan: 200,
        group: x => Math.floor(x.id / 50),
        header: key => Text({ style: { height: 44 }, children: 'g' + String(key) }),
        stickyHeaders: true,
        ref: list,
        style: { width: 400, height: 800 },
        children: rowView,
      });
    }
    return RecycleList<Row>({
      each: items,
      by: x => x.id,
      itemType: x => x.kind,
      estimateSize: 40,
      overscan: 200,
      ref: list,
      style: { width: 400, height: 800 },
      children: rowView,
    });
  }, { width: 400, height: 800 });
  app.frame();
  const mountMs = performance.now() - tMount0;

  const el = list.value!;
  const container = nativeNode(el);
  const content = Host.firstChildOf(container);
  const contentHMount = Host.nodeH(content);

  // Warm up on a different region than the measured one (matching recycle-list-50k.mjs).
  for (let i = 0; i < 200; i++) {
    el.scrollToIndex(40000 + i);
    app.frame();
  }
  const contentHWarmup = Host.nodeH(content);

  // Wall time blocked on the compositor in each measured frame.
  const compositor: number[] = [];
  const scroll: number[] = [], scrollOp: number[] = [], scrollFrame: number[] = [];
  const compScrollStart = compositor.length;
  for (let i = 0; i < 1200; i++) {
    const t0 = performance.now();
    el.scrollToIndex(1000 + i * 2);
    const t1 = performance.now();
    app.frame();
    const t2 = performance.now();
    compositor.push(app.stepMs);
    scroll.push(t2 - t0);
    scrollOp.push(t1 - t0);
    scrollFrame.push(t2 - t1);
  }
  const compScrollEnd = compositor.length;
  const contentHScroll = Host.nodeH(content);

  const measure: number[] = [], measureOp: number[] = [], measureFrame: number[] = [];
  let measureHits = 0;
  let prevContentH = contentHScroll;
  const compMeasureStart = compositor.length;
  for (let i = 0; i < 600; i++) {
    const target = middleRowText(content);
    const nextH = 44 + (i % 9);
    const t0 = performance.now();
    Host.setStyleValue(target, STYLE_HEIGHT, UNIT_PX, nextH);
    const t1 = performance.now();
    app.frame();
    const t2 = performance.now();
    compositor.push(app.stepMs);
    measure.push(t2 - t0);
    measureOp.push(t1 - t0);
    measureFrame.push(t2 - t1);
    const curContentH = Host.nodeH(content);
    if (curContentH !== prevContentH) measureHits++;
    prevContentH = curContentH;
  }
  const compMeasureEnd = compositor.length;
  const contentHMeasure = Host.nodeH(content);

  const spliceInsert: number[] = [], spliceInsertOp: number[] = [], spliceInsertFrame: number[] = [];
  const compInsertStart = compositor.length;
  for (let i = 0; i < 100; i++) {
    const t0 = performance.now();
    items.splice(25000, 0, { id: ROWS + i, kind: i % 3 });
    const t1 = performance.now();
    app.frame();
    const t2 = performance.now();
    compositor.push(app.stepMs);
    spliceInsert.push(t2 - t0);
    spliceInsertOp.push(t1 - t0);
    spliceInsertFrame.push(t2 - t1);
  }
  const compInsertEnd = compositor.length;
  const contentHInsert = Host.nodeH(content);

  const spliceRemove: number[] = [], spliceRemoveOp: number[] = [], spliceRemoveFrame: number[] = [];
  const compRemoveStart = compositor.length;
  for (let i = 0; i < 100; i++) {
    const t0 = performance.now();
    items.splice(1000 + i * 400, 1);
    const t1 = performance.now();
    app.frame();
    const t2 = performance.now();
    compositor.push(app.stepMs);
    spliceRemove.push(t2 - t0);
    spliceRemoveOp.push(t1 - t0);
    spliceRemoveFrame.push(t2 - t1);
  }
  const compRemoveEnd = compositor.length;
  const contentHRemove = Host.nodeH(content);

  const compAll = compositor.slice();
  const spliceAll = spliceInsert.concat(spliceRemove);
  const finalRows = items.length;
  app.stop();

  const result = {
    host: 'native',
    rows: ROWS,
    lanes: LANES,
    grouped: GROUP,
    budgetMs: Math.round(BUDGET * 1000) / 1000,
    mountMs: round2(mountMs),
    scroll: stats(scroll),
    measure: stats(measure),
    spliceInsert: stats(spliceInsert),
    spliceRemove: stats(spliceRemove),
    splice: stats(spliceAll),
    breakdown: {
      scroll: { op: stats(scrollOp), frame: stats(scrollFrame) },
      measure: { op: stats(measureOp), frame: stats(measureFrame) },
      spliceInsert: { op: stats(spliceInsertOp), frame: stats(spliceInsertFrame) },
      spliceRemove: { op: stats(spliceRemoveOp), frame: stats(spliceRemoveFrame) },
    },
    compositorMs: {
      scroll: stats(compAll.slice(compScrollStart, compScrollEnd)),
      measure: stats(compAll.slice(compMeasureStart, compMeasureEnd)),
      spliceInsert: stats(compAll.slice(compInsertStart, compInsertEnd)),
      spliceRemove: stats(compAll.slice(compRemoveStart, compRemoveEnd)),
    },
    checks: {
      contentHMount,
      contentHWarmup,
      contentHScroll,
      contentHMeasure,
      contentHInsert,
      contentHRemove,
      measureHits,
      finalRows,
    },
  };
  console.log(JSON.stringify(result));
}

run();
