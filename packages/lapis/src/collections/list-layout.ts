/** Pure list geometry and identity, shared by every host. No DOM or reactive state.
 *
 * Two geometries:
 * - grid (`columns`, default 1): every line holds one header or up to `columns` items and is as tall as its tallest
 *   box. Line sizes live in a Fenwick tree, so an offset, a window lookup and a re-measured row are O(log n).
 * - lanes (`lanes`): masonry. Each item goes to the shortest lane, a header spans all lanes. Lane heights are kept
 *   at a checkpoint every CHUNK boxes, so a re-measured row replays from its chunk and stops as soon as the lane
 *   heights at a later checkpoint are unchanged.
 * A splice or an option change re-lays the geometry in one linear pass that keeps every surviving box object (no
 * per-row allocation or map rebuild, and a splice patches the box order in place); a measurement does not re-lay anything. The list asks `inputsReady` / `inputMatches` whether the
 * size and group callbacks still answer what the last layout used, so a splice is laid out once, not twice. */
export type ItemSize<T> = number | ((item: T, index: number) => number);
/** `box` links the entry to its layout box (set by the layout; avoids a map lookup per row on every re-layout). */
export interface ListEntry<T> { item: T; key: unknown; box?: ListBox<T> | undefined }
export interface HeaderEntry { key: unknown }
/** `offset`, `extent`, `line` and `lane` are current when the box comes from `box`, `window` or `sticky`. `ordinal` is the
 *  layout position (headers included), `line` the grid line, `section` the header ordinal for headers (otherwise -1), `measured`
 *  the host measurement mirrored from `ListLayout.measured` (0 when none). */
export interface ListBox<T> {
  entry: ListEntry<T> | HeaderEntry; header: boolean; index: number; offset: number; size: number; extent: number; lane: number;
  ordinal: number; line: number; section: number; measured: number;
}
export interface LayoutOptions<T> {
  size?: ItemSize<T> | undefined; estimateSize?: ItemSize<T> | undefined; columns: number; lanes?: number | undefined;
  group?: ((item: T) => unknown) | undefined; headers: boolean;
}
/** The first visible entry before a change, for keeping the visible content in place (see `restore`). Valid until the layout
 *  after the next one (re-layouts alternate between two geometries); the list takes and restores one within a single update.
 *  The entry that `restore` keeps in place depends only on which entries survive, which a splice decides before the layout, so
 *  the layout that patches the box order in place first settles the last anchor taken (`target` / `shift`) instead of the
 *  order being copied for it. */
export interface ListAnchor<T> {
  offset: number; order: ListBox<T>[]; geometry: Geometry; start: number; relative: number;
  settled: boolean; target: ListEntry<T> | HeaderEntry | undefined; shift: number;
}
const CHUNK = 64;
/** Point updates between Fenwick rebuilds, so floating error cannot accumulate. */
const REBASE = 4096;
const HEADER_ESTIMATE = 32;
/** Splices larger than this (a whole replacement) re-lay out from scratch. */
const PATCH_LIMIT = 4096;
class Splice<T> { constructor(readonly index: number, readonly removed: number, readonly added: readonly ListEntry<T>[]) {} }
// The hot loops of a patch live in small monomorphic functions: an optimized patch() that deoptimizes on a branch it had not
// seen (the first removal after many insertions) must not drop a 50k-iteration loop back into the interpreter (a ~30 ms spike).
function copyPrefix(from: Float64Array, to: Float64Array, count: number): void { for (let k = 0; k < count; k++) to[k] = from[k]!; }
function copySizes<T>(order: readonly ListBox<T>[], sizes: Float64Array, from: number): void {
  for (let o = from; o < order.length; o++) sizes[o] = order[o]!.size;
}
/** Ordinals, data indices and header sections from `start`; sizes from a function source (it may read the index). */
function renumber<T>(order: readonly ListBox<T>[], start: number, first: number, section: number, tail: ListBox<T>[], inputs: Float64Array,
  source: ((item: T, index: number) => number) | undefined, fixed: boolean): void {
  let index = first;
  for (let o = start; o < order.length; o++) {
    const box = order[o]!;
    box.ordinal = o; box.index = index;
    if (box.header) { box.section = section + tail.length; tail.push(box); continue; }
    if (source !== undefined) {
      const estimated = positive(source((box.entry as ListEntry<T>).item, index), 'item size');
      inputs[index] = estimated; box.size = !fixed && box.measured > 0 ? box.measured : estimated; box.extent = box.size;
    } else inputs[index] = NaN;
    index++;
  }
}
/** The first ordinal whose box belongs to data index `index` or later (its header, if it has one); boxes' indices never decrease. */
function firstAt<T>(order: readonly ListBox<T>[], index: number): number {
  let left = 0, right = order.length;
  while (left < right) { const middle = Math.floor((left + right) / 2); if (order[middle]!.index < index) left = middle + 1; else right = middle; }
  return left;
}
export function positive(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(name + ' must be finite and positive');
  return value;
}
export function sameKey(a: unknown, b: unknown): boolean { return a === b || (a !== a && b !== b); }
/** The arrays of one layout. A rebuild writes into the spare geometry (the one before the current), so an anchor keeps reading the
 *  one it was taken on, and a re-layout allocates nothing once the capacity fits. */
export class Geometry {
  /** per ordinal */
  readonly sizes: Float64Array; readonly lineOf: Float64Array; readonly starts: Float64Array; readonly laneOf: Float64Array;
  /** grid: line sizes, the Fenwick tree over them and the first ordinal of each line (plus the end) */
  readonly lineSize: Float64Array; readonly tree: Float64Array; readonly lineFirst: Float64Array;
  /** lanes: lane heights before ordinal c * CHUNK */
  readonly checkpoints: Float64Array;
  lines = 0; top = 1; updates = 0; count: number;
  /** lineOf / laneOf / lineFirst hold the one-box-per-line identity for ordinals below this (a re-layout keeps it). */
  identity = 0;
  constructor(count: number, readonly lanes: number, readonly capacity: number = count) {
    this.count = count;
    this.sizes = new Float64Array(capacity); this.lineOf = new Float64Array(lanes > 0 ? 0 : capacity);
    this.starts = new Float64Array(lanes > 0 ? capacity : 0); this.laneOf = new Float64Array(capacity);
    this.lineSize = new Float64Array(lanes > 0 ? 0 : capacity); this.tree = new Float64Array(lanes > 0 ? 0 : capacity + 1);
    this.lineFirst = new Float64Array(lanes > 0 ? 0 : capacity + 1);
    this.checkpoints = new Float64Array(lanes > 0 ? (Math.floor(capacity / CHUNK) + 1) * lanes : 0);
  }
  rebase(): void {
    const n = this.lines, tree = this.tree;
    for (let i = 1; i <= n; i++) tree[i] = this.lineSize[i - 1]!;
    for (let i = 1; i <= n; i++) { const j = i + (i & -i); if (j <= n) tree[j] = tree[j]! + tree[i]!; }
    let top = 1; while (top * 2 <= n) top *= 2;
    this.top = top; this.updates = 0;
  }
  /** Sum of the first `count` lines. */
  prefix(count: number): number {
    let sum = 0;
    for (let i = count; i > 0; i -= i & -i) sum += this.tree[i]!;
    return sum;
  }
  add(line: number, delta: number): void {
    for (let i = line + 1; i <= this.lines; i += i & -i) this.tree[i] = this.tree[i]! + delta;
  }
  /** The first line that ends after `value` (`lines` when none does). */
  search(value: number): number {
    let position = 0, rest = value;
    for (let step = this.top; step > 0; step = Math.floor(step / 2)) {
      const next = position + step;
      if (next <= this.lines && this.tree[next]! <= rest) { position = next; rest -= this.tree[next]!; }
    }
    return position;
  }
  offset(ordinal: number): number { return this.lanes > 0 ? this.starts[ordinal]! : this.prefix(this.lineOf[ordinal]!); }
  extent(ordinal: number): number { return this.lanes > 0 ? this.sizes[ordinal]! : this.lineSize[this.lineOf[ordinal]!]!; }
  line(ordinal: number): number { return this.lanes > 0 ? 0 : this.lineOf[ordinal]!; }
}
export class ListLayout<T> {
  entries: ListEntry<T>[] = [];
  boxes = new Map<ListEntry<T> | HeaderEntry, ListBox<T>>();
  headers: ListBox<T>[] = [];
  /** Boxes in layout order. */
  order: ListBox<T>[] = [];
  readonly measured = new Map<ListEntry<T> | HeaderEntry, number>();
  total = 0;
  /** Full rebuilds, local splice patches and incremental (measurement only) layouts, for tests and benchmarks. */
  rebuilds = 0; patches = 0; increments = 0;
  /** Lanes: boxes placed by the last placement (a full layout, or a measurement's bounded replay). */
  replayed = 0;
  private geometry = new Geometry(0, 0);
  private spare: Geometry | undefined;
  private dirty = true;
  /** A re-layout from scratch is needed (options, invalidation, measurements cleared); otherwise `pending` holds the splices since
   *  the last layout, which `patch` applies locally. */
  private full = true;
  private pending: Splice<T>[] = [];
  private changed: ListBox<T>[] = [];
  private last: LayoutOptions<T> | undefined;
  /** What the size callback answered per entry at the last layout (when it is a function), and the group keys. `inputs` is
   *  a capacity buffer: entry i's answer is `inputs[i]` for i below `inputCount`. */
  private inputs = new Float64Array(0);
  private inputCount = 0;
  /** The last anchor taken and not yet settled (see `ListAnchor`). */
  private anchored: ListAnchor<T> | undefined;
  /** The first ordinal the last `patchOrder` renumbered. */
  private low = 0;
  private groupsUsed: unknown[] | undefined;
  /** True when the last layout is current and used the same callback answers: `inputsReady(grouped)` first, then
   *  `inputMatches(i, size, group)` for each entry (size NaN when the size is a number). */
  inputsReady(grouped: boolean): boolean {
    return !this.dirty && this.last !== undefined && this.inputCount === this.entries.length && (this.groupsUsed !== undefined) === grouped;
  }
  inputMatches(index: number, size: number, group: unknown): boolean {
    const used = this.inputs[index]!;
    return (size === used || (size !== size && used !== used)) && (this.groupsUsed === undefined || sameKey(group, this.groupsUsed[index]));
  }
  /** Only the changed splice is reconciled. Unaffected entries keep their identity. An entry whose key is reused
   *  by another item keeps its identity but loses its measurement: the row shows other data now. */
  splice(index: number, count: number, added: readonly T[], key: (item: T) => unknown): void {
    const available = new Map<unknown, ListEntry<T>[]>();
    for (const entry of this.entries.slice(index, index + count)) {
      const matches = available.get(entry.key) ?? []; matches.push(entry); available.set(entry.key, matches);
    }
    const next = added.map(item => {
      const id = key(item), matches = available.get(id), entry = matches?.shift();
      if (!entry) { const created: ListEntry<T> = { item, key: id, box: undefined }; return created; }
      if (entry.item !== item) { this.measured.delete(entry); if (entry.box) entry.box.measured = 0; }
      entry.item = item; return entry;
    });
    for (const matches of available.values()) for (const entry of matches) { this.measured.delete(entry); this.boxes.delete(entry); entry.box = undefined; }
    // Small splices move the tail in place; large ones (a whole replacement) avoid variadic argument limits.
    if (next.length <= 4096) this.entries.splice(index, count, ...next);
    else this.entries = [...this.entries.slice(0, index), ...next, ...this.entries.slice(index + count)];
    this.dirty = true;
    if (next.length > PATCH_LIMIT || count > PATCH_LIMIT) this.full = true;
    else this.pending.push(new Splice(index, count, next));
  }
  /** Size callbacks or group keys may answer differently now: the next layout rebuilds. */
  invalidate(): void { this.dirty = true; this.full = true; }
  clearMeasurements(): void { this.measured.clear(); for (const box of this.order) box.measured = 0; this.dirty = true; this.full = true; }
  /** A host measurement of a box's main axis. Applied by the next `layout`, incrementally when nothing else changed. */
  measure(entry: ListEntry<T> | HeaderEntry, size: number): void {
    const box = this.boxes.get(entry);
    // An entry without a box has left the list: a late measurement of a removed (focused) row is not kept.
    if (!box || !(size > 0) || this.measured.get(entry) === size) return;
    this.measured.set(entry, size);
    box.measured = size;
    if (box.header || this.last?.size === undefined) this.changed.push(box);
  }
  layout(options: LayoutOptions<T>): void {
    const lanes = options.lanes ?? 0, last = this.last;
    if (lanes !== 0 && (!Number.isInteger(lanes) || lanes < 1)) throw new RangeError('lanes must be a positive integer');
    if (lanes !== 0 && options.columns !== 1) throw new TypeError('Provide columns or lanes, not both');
    const same = last !== undefined && last.size === options.size && last.estimateSize === options.estimateSize && last.columns === options.columns
      && (last.lanes ?? 0) === lanes && last.group === options.group && last.headers === options.headers;
    this.last = options;
    if (this.dirty && same && !this.full && lanes === 0 && (!options.headers || options.group !== undefined)) this.patch(options);
    else if (this.dirty || !same) {
      // The same after a rebuild that threw: the order it leaves is not the entries'.
      try { this.rebuild(options, lanes); } catch (error) { this.dirty = true; this.full = true; throw error; }
    }
    else if (this.changed.length > 0) this.apply();
  }
  /** Lays out the pending splices locally: each one replaces only the boxes of its removed entries and the group headers around it
   *  (a header can only appear or go at the splice's two edges), keeps every other box object, and renumbers the boxes after it.
   *  The geometry is the same typed-array pass as a rebuild (the one-box-per-line identity is kept). */
  private patch(options: LayoutOptions<T>): void {
    this.patches++; this.dirty = false;
    if (this.anchored !== undefined) { this.settle(this.anchored); this.anchored = undefined; }
    // A callback that throws leaves the order half patched: the next layout rebuilds from the entries.
    try { this.patchOrder(options); } catch (error) { this.dirty = true; this.full = true; throw error; }
    const order = this.order, boxes = order.length, spare = this.spare, current = this.geometry, low = this.low;
    const geometry = spare !== undefined && spare.lanes === 0 && spare.capacity >= boxes ? spare : new Geometry(boxes, 0, boxes + (boxes >> 2) + 16);
    geometry.count = boxes; geometry.lines = 0;
    copyPrefix(current.sizes, geometry.sizes, Math.min(low, current.count));
    copySizes(order, geometry.sizes, low);
    this.spare = current; this.geometry = geometry;
    this.lineUp(options.columns, this.headers.length > 0);
    if (this.changed.length > 0) this.apply();
  }
  /** Sizes the answer buffer for `count` entries, keeping the answers of entries below `keep`. */
  private reserveInputs(count: number, keep: number): void {
    if (this.inputs.length < count) {
      const grown = new Float64Array(count + (count >> 2) + 16);
      copyPrefix(this.inputs, grown, Math.min(keep, this.inputCount));
      this.inputs = grown;
    }
    this.inputCount = count;
  }
  private patchOrder(options: LayoutOptions<T>): void {
    const source = options.size ?? options.estimateSize!, computed = typeof source === 'function';
    const fixed = options.size !== undefined, group = options.group, headersOn = options.headers;
    const order = this.order, groups = this.groupsUsed;
    let headers = this.headers, low = order.length, count = this.inputCount;
    for (const splice of this.pending) {
      const i = splice.index, r = splice.removed, added = splice.added;
      // [start, end): the boxes of entries [i, i + r) and the headers in front of entries i … i + r.
      const start = firstAt(order, i);
      let end = firstAt(order, i + r);
      if (end < order.length && order[end]!.header) end++;
      const pool = new Map<unknown, ListBox<T>[]>();
      for (let o = start; o < end; o++) {
        const box = order[o]!;
        if (box.header) { const key = (box.entry as HeaderEntry).key, list = pool.get(key) ?? []; list.push(box); pool.set(key, list); }
      }
      const local: ListBox<T>[] = [], keys: unknown[] = [];
      let previous: unknown = i > 0 && groups !== undefined ? groups[i - 1] : undefined;
      const header = (key: unknown, index: number): void => {
        let box = pool.get(key)?.shift();
        if (!box) {
          const created: HeaderEntry = { key };
          box = { entry: created, header: true, index, offset: 0, size: 0, extent: 0, lane: 0, ordinal: 0, line: 0, section: 0, measured: 0 };
          this.boxes.set(created, box);
        }
        box.size = box.measured > 0 ? box.measured : HEADER_ESTIMATE; box.extent = box.size;
        local.push(box);
      };
      for (let k = 0; k < added.length; k++) {
        const entry = added[k]!, key = group?.(entry.item), index = i + k;
        if (headersOn && (index === 0 || !sameKey(key, previous))) header(key, index);
        previous = key; keys.push(key);
        let box = entry.box;
        if (box === undefined || box.entry !== entry) {
          box = { entry, header: false, index, offset: 0, size: 0, extent: 0, lane: 0, ordinal: 0, line: 0, section: -1, measured: this.measured.get(entry) ?? 0 };
          entry.box = box; this.boxes.set(entry, box);
        }
        if (!computed) { const estimated = positive(source as number, 'item size'); box.size = !fixed && box.measured > 0 ? box.measured : estimated; box.extent = box.size; }
        local.push(box);
      }
      // The entry after the splice keeps its box; its header is re-decided against the new neighbour.
      if (headersOn && end < order.length) {
        const key = groups![i + r];
        if (i + added.length === 0 || !sameKey(key, previous)) header(key, i + added.length);
      }
      for (const list of pool.values()) for (const box of list) { this.measured.delete(box.entry); this.boxes.delete(box.entry); }
      order.splice(start, end - start, ...local);
      if (groups !== undefined) groups.splice(i, r, ...keys);
      // Renumber from the splice: ordinals, data indices, header sections; recompute sizes from a function source (it may read the index).
      let section = 0;
      while (section < headers.length && headers[section]!.ordinal < start) section++;
      count += added.length - r;
      const tail: ListBox<T>[] = [];
      this.reserveInputs(count, i);
      renumber(order, start, i, section, tail, this.inputs, computed ? source as (item: T, index: number) => number : undefined, fixed);
      headers = [...headers.slice(0, section), ...tail];
      this.headers = headers;
      if (start < low) low = start;
    }
    this.pending = [];
    this.low = low;
  }
  private rebuild(options: LayoutOptions<T>, lanes: number): void {
    const previous = new Map<unknown, ListBox<T>[]>();
    for (const box of this.headers) {
      const key = (box.entry as HeaderEntry).key, matches = previous.get(key) ?? [];
      matches.push(box); previous.set(key, matches);
    }
    this.rebuilds++; this.dirty = false; this.full = false; this.pending = []; this.changed = []; this.headers = [];
    const n = this.entries.length, order: ListBox<T>[] = [], source = options.size ?? options.estimateSize!;
    const inputs = new Float64Array(n), groups: unknown[] | undefined = options.group ? [] : undefined;
    let lastGroup: unknown;
    for (let index = 0; index < n; index++) {
      const entry = this.entries[index]!, group = options.group?.(entry.item);
      if (options.headers && (index === 0 || !sameKey(group, lastGroup))) {
        let header = previous.get(group)?.shift();
        if (!header) {
          const created: HeaderEntry = { key: group };
          header = { entry: created, header: true, index, offset: 0, size: 0, extent: 0, lane: 0, ordinal: 0, line: 0, section: 0, measured: 0 };
          this.boxes.set(created, header);
        }
        const size = this.measured.get(header.entry) ?? HEADER_ESTIMATE;
        header.index = index; header.ordinal = order.length; header.section = this.headers.length; header.size = size; header.extent = size;
        this.headers.push(header); order.push(header);
      }
      lastGroup = group;
      if (groups) groups.push(group);
      const estimated = positive(typeof source === 'function' ? source(entry.item, index) : source, 'item size');
      inputs[index] = typeof source === 'function' ? estimated : NaN;
      let box = entry.box;
      if (box === undefined || box.entry !== entry) {
        box = { entry, header: false, index, offset: 0, size: 0, extent: 0, lane: 0, ordinal: 0, line: 0, section: -1, measured: this.measured.get(entry) ?? 0 };
        entry.box = box; this.boxes.set(entry, box);
      }
      const size = options.size === undefined && box.measured > 0 ? box.measured : estimated;
      box.index = index; box.ordinal = order.length; box.size = size; box.extent = size;
      order.push(box);
    }
    for (const matches of previous.values()) for (const box of matches) { this.measured.delete(box.entry); this.boxes.delete(box.entry); }
    this.order = order; this.inputs = inputs; this.inputCount = n; this.groupsUsed = groups;
    const count = order.length, spare = this.spare;
    const geometry = spare !== undefined && spare.lanes === lanes && spare.capacity >= count ? spare : new Geometry(count, lanes, count + (count >> 2) + 16);
    geometry.count = count; geometry.lines = 0;
    for (let i = 0; i < count; i++) geometry.sizes[i] = order[i]!.size;
    this.spare = this.geometry; this.geometry = geometry;
    // The next re-layout writes into the spare: give it the capacity now, so a splice never allocates (or waits for) 7 arrays.
    if (this.spare.lanes !== lanes || this.spare.capacity < count) this.spare = new Geometry(0, lanes, geometry.capacity);
    if (lanes > 0) this.place(0, count); else this.lineUp(options.columns, this.headers.length > 0);
  }
  /** Grid lines: a header owns its line, items fill lines of `columns`. Without headers it only touches the typed arrays. */
  private lineUp(columns: number, headers: boolean): void {
    const g = this.geometry, order = this.order, count = g.count;
    if (columns === 1) {
      // One box per line (a header owns its line anyway): the line arrays are the identity and the sizes.
      const sizes = g.sizes, lineSize = g.lineSize;
      if (g.identity < count) {
        const lineOf = g.lineOf, laneOf = g.laneOf, lineFirst = g.lineFirst;
        for (let o = g.identity; o < count; o++) { lineOf[o] = o; laneOf[o] = 0; lineFirst[o] = o; }
        g.identity = count;
      }
      for (let o = 0; o < count; o++) lineSize[o] = sizes[o]!;
      g.lineFirst[count] = count; g.lines = count; g.rebase();
      this.total = g.prefix(count);
      return;
    }
    let lines = 0, filled = columns, size = 0;
    g.identity = 0;
    for (let o = 0; o < count; o++) {
      const header = headers && order[o]!.header;
      if (header || filled === columns) {
        if (lines > 0) g.lineSize[lines - 1] = size;
        g.lineFirst[lines] = o; lines++; filled = 0; size = 0;
      }
      g.lineOf[o] = lines - 1; g.laneOf[o] = header ? 0 : filled;
      filled = header ? columns : filled + 1;
      const own = g.sizes[o]!;
      if (own > size) size = own;
    }
    if (lines > 0) g.lineSize[lines - 1] = size;
    g.lineFirst[lines] = count; g.lines = lines; g.rebase();
    this.total = g.prefix(lines);
  }
  /** Masonry placement from the chunk of `from`; stops at a checkpoint past `until` whose lane heights did not change. */
  private place(from: number, until: number): void {
    const g = this.geometry, order = this.order, lanes = g.lanes, heights = new Float64Array(lanes);
    const chunk = Math.floor(from / CHUNK);
    for (let l = 0; l < lanes; l++) heights[l] = g.checkpoints[chunk * lanes + l]!;
    for (let o = chunk * CHUNK; o < order.length; o++) {
      if (o % CHUNK === 0) {
        const base = (o / CHUNK) * lanes;
        let same = true;
        for (let l = 0; l < lanes; l++) if (g.checkpoints[base + l] !== heights[l]) same = false;
        if (same && o > until && o > chunk * CHUNK) { this.replayed = o - chunk * CHUNK; return; } // the rest and the total are unchanged
        for (let l = 0; l < lanes; l++) g.checkpoints[base + l] = heights[l]!;
      }
      const box = order[o]!, size = g.sizes[o]!;
      if (box.header) {
        let start = 0;
        for (let l = 0; l < lanes; l++) if (heights[l]! > start) start = heights[l]!;
        for (let l = 0; l < lanes; l++) heights[l] = start + size;
        g.starts[o] = start; g.laneOf[o] = 0;
      } else {
        let lane = 0;
        for (let l = 1; l < lanes; l++) if (heights[l]! < heights[lane]!) lane = l;
        g.starts[o] = heights[lane]!; heights[lane] = heights[lane]! + size; g.laneOf[o] = lane;
      }
    }
    if (order.length % CHUNK === 0) {
      const base = (order.length / CHUNK) * lanes;
      for (let l = 0; l < lanes; l++) g.checkpoints[base + l] = heights[l]!;
    }
    let total = 0;
    for (let l = 0; l < lanes; l++) if (heights[l]! > total) total = heights[l]!;
    this.total = total; this.replayed = order.length - chunk * CHUNK;
  }
  /** Measurements only: point updates of the lines (grid) or a bounded replay (lanes). */
  private apply(): void {
    const g = this.geometry, changed = this.changed;
    this.changed = []; this.increments++;
    let from = g.count, until = -1;
    for (const box of changed) {
      if (this.boxes.get(box.entry) !== box) continue;
      const size = this.measured.get(box.entry);
      if (size === undefined || size === g.sizes[box.ordinal]) continue;
      box.size = size; g.sizes[box.ordinal] = size;
      if (box.ordinal < from) from = box.ordinal;
      if (box.ordinal > until) until = box.ordinal;
      if (g.lanes > 0) continue;
      const line = g.lineOf[box.ordinal]!;
      let max = 0;
      for (let o = g.lineFirst[line]!; o < g.lineFirst[line + 1]!; o++) if (g.sizes[o]! > max) max = g.sizes[o]!;
      const delta = max - g.lineSize[line]!;
      if (delta !== 0) { g.lineSize[line] = max; g.add(line, delta); g.updates++; }
    }
    if (until < 0) return;
    if (g.lanes > 0) { this.place(from, until); return; }
    if (g.updates >= REBASE) g.rebase();
    this.total = g.prefix(g.lines);
  }
  private fresh(box: ListBox<T>, offset: number): ListBox<T> {
    const g = this.geometry, o = box.ordinal;
    box.offset = offset; box.extent = g.extent(o); box.size = g.sizes[o]!; box.line = g.line(o); box.lane = g.laneOf[o]!;
    return box;
  }
  /** The current box of an entry, or undefined when it is not in the layout. */
  box(entry: ListEntry<T> | HeaderEntry): ListBox<T> | undefined {
    const box = this.boxes.get(entry);
    return box && this.fresh(box, this.geometry.offset(box.ordinal));
  }
  window(offset: number, viewport: number, overscan: number): ListBox<T>[] {
    const low = Math.max(0, offset - overscan), high = offset + viewport + overscan, g = this.geometry, result: ListBox<T>[] = [];
    if (g.lanes === 0) {
      let line = g.search(low), at = g.prefix(line);
      for (; line < g.lines && at < high; line++) {
        for (let o = g.lineFirst[line]!; o < g.lineFirst[line + 1]!; o++) result.push(this.fresh(this.order[o]!, at));
        at += g.lineSize[line]!;
      }
      return result;
    }
    // Lanes: starts never decrease, so [first, end) start inside the range and at most one box per lane before it reaches in.
    const first = this.firstStart(low), end = this.firstStart(high), seen = new Float64Array(g.lanes);
    let lanes = 0;
    const before: ListBox<T>[] = [];
    for (let o = first - 1; o >= 0 && lanes < g.lanes; o--) {
      const box = this.order[o]!;
      if (box.header) { if (g.starts[o]! + g.sizes[o]! > low) before.push(this.fresh(box, g.starts[o]!)); break; }
      const lane = g.laneOf[o]!;
      if (seen[lane] !== 0) continue;
      seen[lane] = 1; lanes++;
      if (g.starts[o]! + g.sizes[o]! > low) before.push(this.fresh(box, g.starts[o]!));
    }
    for (let i = before.length - 1; i >= 0; i--) result.push(before[i]!);
    for (let o = first; o < end; o++) result.push(this.fresh(this.order[o]!, g.starts[o]!));
    return result;
  }
  /** Lanes: the first ordinal whose start is at least `value`. */
  private firstStart(value: number): number {
    let left = 0, right = this.order.length;
    while (left < right) { const middle = Math.floor((left + right) / 2); if (this.geometry.starts[middle]! < value) left = middle + 1; else right = middle; }
    return left;
  }
  sticky(offset: number): ListBox<T> | undefined {
    let left = 0, right = this.headers.length;
    while (left < right) {
      const middle = Math.floor((left + right) / 2);
      if (this.geometry.offset(this.headers[middle]!.ordinal) <= offset) left = middle + 1; else right = middle;
    }
    const box = this.headers[left - 1];
    if (!box) return undefined;
    const next = this.headers[left], fresh = this.box(box.entry)!;
    return { ...fresh, offset: Math.min(offset, (next ? this.geometry.offset(next.ordinal) : Infinity) - fresh.size) };
  }
  /** From a header to the next header (or the end): the box its sticky header is confined to. */
  groupExtent(header: ListBox<T>): number {
    const next = this.headers[header.section + 1];
    return (next ? this.geometry.offset(next.ordinal) : this.total) - this.geometry.offset(header.ordinal);
  }
  /** The first entry (not header) whose box reaches past `offset`, with its distance from it. */
  anchor(offset: number): ListAnchor<T> {
    const g = this.geometry, order = this.order;
    let start = -1;
    if (g.lanes === 0) {
      for (let line = g.search(offset); line < g.lines && start < 0; line++) {
        for (let o = g.lineFirst[line]!; o < g.lineFirst[line + 1]!; o++) if (!order[o]!.header) { start = o; break; }
      }
    } else {
      const first = this.firstStart(offset);
      for (let o = first - 1, lanes = 0, seen = new Float64Array(g.lanes); o >= 0 && lanes < g.lanes; o--) {
        if (order[o]!.header) break;
        const lane = g.laneOf[o]!;
        if (seen[lane] !== 0) continue;
        seen[lane] = 1; lanes++;
        if (g.starts[o]! + g.sizes[o]! > offset) start = o;
      }
      for (let o = first; start < 0 && o < order.length; o++) if (!order[o]!.header) start = o;
    }
    const anchor: ListAnchor<T> = { offset, order, geometry: g, start, relative: start < 0 ? 0 : g.offset(start) - offset, settled: false, target: undefined, shift: 0 };
    this.anchored = anchor;
    return anchor;
  }
  /** Picks the entry `restore` keeps in place: the anchor entry if it survives, else the next surviving entry after it, then before
   *  it, read on the order and geometry the anchor was taken on. Entries survive or go at `splice` time, so this may run before
   *  the layout. */
  private settle(anchor: ListAnchor<T>): void {
    if (anchor.settled) return;
    anchor.settled = true;
    const order = anchor.order, g = anchor.geometry;
    const pick = (o: number, shift: number): boolean => {
      const entry = order[o]!.entry;
      if (order[o]!.header || !this.boxes.has(entry)) return false;
      anchor.target = entry; anchor.shift = shift;
      return true;
    };
    if (anchor.start >= 0) {
      if (pick(anchor.start, anchor.relative)) return;
      for (let o = anchor.start + 1; o < order.length; o++) if (pick(o, g.offset(o) - anchor.offset)) return;
    }
    for (let o = (anchor.start < 0 ? order.length : anchor.start) - 1; o >= 0; o--) if (pick(o, g.offset(o) - anchor.offset)) return;
  }
  /** Keep the anchor entry where it was; if it is gone, the next surviving entry after it, then before it. */
  restore(anchor: ListAnchor<T>, fallback: number): number {
    this.settle(anchor);
    if (this.anchored === anchor) this.anchored = undefined;
    const box = anchor.target === undefined ? undefined : this.boxes.get(anchor.target);
    return box === undefined ? fallback : this.geometry.offset(box.ordinal) - anchor.shift;
  }
  /** Consistency of identity and geometry (tests, and the list's debug path): throws on a stale or reused entry, a
   *  measurement of an entry that left the list, or a prefix sum / lane placement that disagrees with a recount. */
  verify(): void {
    const g = this.geometry, order = this.order, seen = new Set<ListEntry<T> | HeaderEntry>();
    if (this.dirty) throw new Error('lapis list: verify needs a layout after the last change');
    const listed = new Set<ListEntry<T>>();
    for (let i = 0; i < this.entries.length; i++) {
      if (listed.has(this.entries[i]!)) throw new Error('lapis list: entry reused at position ' + i);
      listed.add(this.entries[i]!);
    }
    if (order.length !== this.entries.length + this.headers.length || this.boxes.size !== order.length) throw new Error('lapis list: box count does not match entries');
    let index = 0;
    for (let o = 0; o < order.length; o++) {
      const box = order[o]!;
      if (seen.has(box.entry)) throw new Error('lapis list: entry reused at ordinal ' + o);
      seen.add(box.entry);
      if (box.ordinal !== o || this.boxes.get(box.entry) !== box) throw new Error('lapis list: stale box at ordinal ' + o);
      if (!box.header) {
        if (this.entries[index] !== box.entry || box.index !== index) throw new Error('lapis list: entry ' + index + ' is out of order');
        index++;
      }
    }
    for (const entry of this.measured.keys()) if (!this.boxes.has(entry)) throw new Error('lapis list: stale measurement of a removed entry');
    const tolerance = 1e-6 * Math.max(1, this.total);
    if (g.lanes === 0) {
      let at = 0;
      for (let line = 0; line < g.lines; line++) {
        let max = 0;
        for (let o = g.lineFirst[line]!; o < g.lineFirst[line + 1]!; o++) if (g.sizes[o]! > max) max = g.sizes[o]!;
        if (max !== g.lineSize[line]) throw new Error('lapis list: line ' + line + ' size is stale');
        if (Math.abs(g.prefix(line) - at) > tolerance) throw new Error('lapis list: prefix sum of line ' + line + ' is stale');
        at += max;
      }
      if (Math.abs(at - this.total) > tolerance) throw new Error('lapis list: total is stale');
    } else {
      const heights = new Float64Array(g.lanes);
      for (let o = 0; o < order.length; o++) {
        let start: number;
        if (order[o]!.header) { start = 0; for (let l = 0; l < g.lanes; l++) start = Math.max(start, heights[l]!); for (let l = 0; l < g.lanes; l++) heights[l] = start + g.sizes[o]!; }
        else { let lane = 0; for (let l = 1; l < g.lanes; l++) if (heights[l]! < heights[lane]!) lane = l; start = heights[lane]!; heights[lane] = start + g.sizes[o]!; }
        if (start !== g.starts[o]) throw new Error('lapis list: lane placement of ordinal ' + o + ' is stale');
      }
      let total = 0; for (let l = 0; l < g.lanes; l++) total = Math.max(total, heights[l]!);
      if (total !== this.total) throw new Error('lapis list: total is stale');
    }
    for (const box of order) {
      if ((this.measured.get(box.entry) ?? 0) !== box.measured) throw new Error('lapis list: measurement mirror of ordinal ' + box.ordinal + ' is stale');
      if (!box.header && (box.entry as ListEntry<T>).box !== box) throw new Error('lapis list: entry ' + box.index + ' is linked to another box');
    }
  }
}
export function aligned(offset: number, size: number, viewport: number, current: number, align: 'start' | 'center' | 'end' | 'nearest'): number {
  if (align === 'center') return offset - (viewport - size) / 2;
  if (align === 'end') return offset + size - viewport;
  if (align === 'nearest') {
    if (offset < current) return offset;
    if (offset + size > current + viewport) return offset + size - viewport;
    return current;
  }
  return offset;
}
