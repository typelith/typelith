// Headless 120 Hz photo grid. Timer delivery and the compositor wait are outside UI time.
import * as proc from 'lith:process';
import { Image, RecycleList, ref, type ImageLoader } from '../../src/index.js';
import type { VirtualListElement } from '../../src/dom/dom-types.js';
import { renderNativeTest } from '../../src/host/testing/probe.js';

const columns = 8, count = 100000, size = 64;
const bytes = Uint8Array.from(atob(proc.env['PHOTO_PNG']!), c => c.charCodeAt(0));
const thumbnail = new Blob([bytes], { type: 'image/png' });
let started = 0, aborted = 0, loaded = 0, errors = 0;
function photo(id: number): ImageLoader {
  return {
    key: String(id),
    load(signal: AbortSignal): Promise<Blob> {
      started++;
      return new Promise<Blob>((resolve, reject) => {
        const timer = setTimeout(() => {
          signal.removeEventListener('abort', cancel);
          resolve(thumbnail);
        }, 5);
        const cancel = (): void => { aborted++; clearTimeout(timer); reject(signal.reason); };
        signal.addEventListener('abort', cancel);
      });
    },
  };
}
function stats(times: number[], starts: number, aborts: number) {
  times.sort((a, b) => a - b);
  const percentile = (p: number): number => Math.round(times[Math.ceil(p * times.length) - 1]! * 1000) / 1000;
  return {
    frames: times.length, p50: percentile(.5), p95: percentile(.95), p99: percentile(.99),
    above8ms: times.filter(ms => ms > 8).length, started: started - starts, aborted: aborted - aborts,
  };
}
const items: number[] = [];
for (let i = 0; i < count; i++) items.push(i);
const list = ref<VirtualListElement>();
const app = renderNativeTest(() => RecycleList<number>({
  each: items, columns, size, ref: list, style: { width: 512, height: 640 },
  children: item => Image({
    get src() { return photo(item.value); },
    style: { width: size, height: size },
    onLoad: () => { loaded++; }, onError: () => { errors++; },
  }),
}), { width: 512, height: 640 });

let row = 0;
async function scroll(frames: number, distance: number) {
  const starts = started, aborts = aborted, ui: number[] = [];
  let direction = 1;
  for (let i = 0; i < frames; i++) {
    const next = row + direction * distance;
    if (next < 0 || next > count / columns - 10) direction = -direction;
    row += direction * distance;
    const before = performance.now();
    list.value!.scrollToIndex(row * columns);
    app.frame(1000 / 120);
    const elapsed = performance.now() - before;
    ui.push(elapsed - app.stepMs);
    await app.waitIoAsync(Math.max(0, 1000 / 120 - elapsed));
  }
  return stats(ui, starts, aborts);
}
try {
  app.frame();
  const scrollUiMs = await scroll(300, 1);
  const jumpUiMs = await scroll(60, 1000);
  console.log(JSON.stringify({ host: 'native', count, columns, scrollUiMs, jumpUiMs, started, aborted, loaded, errors }));
  if (!loaded || errors) throw new Error('photo-grid: expected decoded thumbnails without errors');
} finally {
  app.stop();
}
