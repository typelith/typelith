// Tarjan processes children before their parents. Each SCC is represented by its
// bisimulation quotient, with external edges pointing at already canonical keys.
import { compareLex, type LocalTypeId } from "../ids.ts";
import { CanonHasher, type CanonHash64, IntTupleInterner, IntVec, LocalStringTable } from "./int-tuples.ts";
import { typeEntryChildren } from "./type-walk.gen.ts";
import { TY_UNION, TY_INTERSECTION, TY_CLASS, TY_ENUM, TY_IFACE, TY_MACHINE, TY_POLY_THIS, TY_TPARAM, TY_WELLKNOWN_SYM, type TypeTable } from "./types.ts";

interface CanonComponent {
  readonly labels: readonly string[];
  readonly external: readonly CanonKey[];
  readonly rows: readonly Int32Array[];
}

interface CanonOrder {
  readonly hash: CanonHash64;
  readonly group: number;
  readonly nominal: string;
  readonly tag: number;
}

export interface CanonKey extends CanonOrder {
  readonly root: number;
  readonly component: CanonComponent;
}

const EMPTY_LABELS: readonly string[] = [];
const EMPTY_EXTERNALS: readonly CanonKey[] = [];
const EMPTY_ROWS: readonly Int32Array[] = [];
const EMPTY_COMPONENT: CanonComponent = { labels: EMPTY_LABELS, external: EMPTY_EXTERNALS, rows: EMPTY_ROWS };
const ZERO_FN = (): number => 0;

export const NO_CANON_KEY: CanonKey = { hash: { hi: 0, lo: 0 }, group: 9, nominal: "", tag: 0, root: 0, component: EMPTY_COMPONENT };

export function unfilledCanonKey(id: LocalTypeId): CanonKey {
  return { hash: { hi: 0, lo: 0 }, group: 4, nominal: "", tag: 0, root: id, component: EMPTY_COMPONENT };
}

function compareWords(a: Int32Array, b: Int32Array): number {
  if (a === b) return 0;
  const minLen = a.length < b.length ? a.length : b.length;
  for (let i = 0; i < minLen; i++) {
    const d = a[i]! - b[i]!;
    if (d !== 0) return d;
  }
  return a.length - b.length;
}

function compareLabels(a: readonly string[], b: readonly string[]): number {
  if (a === b) return 0;
  const minLen = a.length < b.length ? a.length : b.length;
  for (let i = 0; i < minLen; i++) {
    const d = compareLex(a[i]!, b[i]!);
    if (d !== 0) return d;
  }
  return a.length - b.length;
}

function compareRows(a: readonly Int32Array[], b: readonly Int32Array[]): number {
  if (a === b) return 0;
  const minLen = a.length < b.length ? a.length : b.length;
  for (let i = 0; i < minLen; i++) {
    const d = compareWords(a[i]!, b[i]!);
    if (d !== 0) return d;
  }
  return a.length - b.length;
}

function compareExternals(a: readonly CanonKey[], b: readonly CanonKey[]): number {
  if (a === b) return 0;
  const minLen = a.length < b.length ? a.length : b.length;
  for (let i = 0; i < minLen; i++) {
    const d = compareCanonKeys(a[i]!, b[i]!);
    if (d !== 0) return d;
  }
  return a.length - b.length;
}

function compareCanonOrder(a: CanonOrder, b: CanonOrder): number {
  return a.group - b.group || a.tag - b.tag || a.hash.hi - b.hash.hi || a.hash.lo - b.hash.lo ||
    compareLex(a.nominal, b.nominal);
}

export function compareCanonKeys(a: CanonKey, b: CanonKey): number {
  if (a === b) return 0;
  const d = compareCanonOrder(a, b);
  if (d !== 0) return d;
  const x = a.component;
  const y = b.component;
  if (x !== y) {
    const c = compareLabels(x.labels, y.labels) || compareRows(x.rows, y.rows) || compareExternals(x.external, y.external);
    if (c !== 0) return c;
  }
  return a.root - b.root;
}

/** Per-TypeTable hash-consing pool for row tuples, CanonComponent quotients, and CanonKey nodes. */
class CanonConsPool {
  private readonly strings = new LocalStringTable();
  private readonly rowTuples = new IntTupleInterner(128);
  private readonly compTuples = new IntTupleInterner(128);
  private readonly keyTuples = new IntTupleInterner(128);
  private readonly scratch = new IntVec(32);
  private readonly rowsById: (Int32Array | undefined)[] = [undefined];
  private readonly compsById: (CanonComponent | undefined)[] = [undefined];
  private readonly hashersByCompId: (CanonHasher | undefined)[] = [undefined];
  private readonly keysById: (CanonKey | undefined)[] = [undefined];
  private readonly idByRow = new Map<Int32Array, number>(); // detour-ok: per-TypeTable hash-consing row identity index
  private readonly idByComp = new Map<CanonComponent, number>(); // detour-ok: per-TypeTable hash-consing CanonComponent identity index
  private readonly idByKey = new Map<CanonKey, number>(); // detour-ok: per-TypeTable hash-consing CanonKey identity index

  constructor() {
    this.scratch.clear();
    this.scratch.push(0);
    this.scratch.push(0);
    this.scratch.push(0);
    const emptyId = this.compTuples.intern(this.scratch.buf, 0, 3);
    this.compsById.push(EMPTY_COMPONENT);
    this.hashersByCompId.push(undefined);
    this.idByComp.set(EMPTY_COMPONENT, emptyId);
  }

  internRowBuf(buf: Int32Array, len: number): number {
    const rid = this.rowTuples.intern(buf, 0, len);
    if (rid >= this.rowsById.length) {
      const copy = buf.slice(0, len);
      this.rowsById.push(copy);
      this.idByRow.set(copy, rid);
    }
    return rid;
  }

  private ensureRowId(row: Int32Array): number {
    const hit = this.idByRow.get(row);
    if (hit !== undefined) return hit;
    const rid = this.rowTuples.intern(row, 0, row.length);
    if (rid >= this.rowsById.length) {
      this.rowsById.push(row);
    }
    this.idByRow.set(row, rid);
    return rid;
  }

  private ensureComponentId(comp: CanonComponent): number {
    const hit = this.idByComp.get(comp);
    if (hit !== undefined) return hit;
    const extLen = comp.external.length;
    let extIds: Int32Array | null = null;
    if (extLen > 0) {
      extIds = new Int32Array(extLen);
      for (let i = 0; i < extLen; i++) extIds[i] = this.ensureKeyId(comp.external[i]!);
    }
    const rowLen = comp.rows.length;
    let rowIds: Int32Array | null = null;
    if (rowLen > 0) {
      rowIds = new Int32Array(rowLen);
      for (let i = 0; i < rowLen; i++) rowIds[i] = this.ensureRowId(comp.rows[i]!);
    }
    this.scratch.clear();
    this.scratch.push(comp.labels.length);
    for (let i = 0; i < comp.labels.length; i++) this.scratch.push(this.strings.intern(comp.labels[i]!));
    this.scratch.push(extLen);
    if (extIds !== null) {
      for (let i = 0; i < extLen; i++) this.scratch.push(extIds[i]!);
    }
    this.scratch.push(rowLen);
    if (rowIds !== null) {
      for (let i = 0; i < rowLen; i++) this.scratch.push(rowIds[i]!);
    }
    const cid = this.compTuples.intern(this.scratch.buf, 0, this.scratch.len);
    if (cid >= this.compsById.length) {
      this.compsById.push(comp);
      this.hashersByCompId.push(undefined);
    }
    this.idByComp.set(comp, cid);
    return cid;
  }

  ensureKeyId(key: CanonKey): number {
    const hit = this.idByKey.get(key);
    if (hit !== undefined) return hit;
    const compId = this.ensureComponentId(key.component);
    this.scratch.clear();
    this.scratch.push(compId);
    this.scratch.push(key.root);
    this.scratch.push(key.group);
    this.scratch.push(key.tag);
    this.scratch.push(this.strings.intern(key.nominal));
    this.scratch.push(key.hash.hi | 0);
    this.scratch.push(key.hash.lo | 0);
    const kid = this.keyTuples.intern(this.scratch.buf, 0, 7);
    if (kid >= this.keysById.length) {
      this.keysById.push(key);
    }
    this.idByKey.set(key, kid);
    return kid;
  }

  internComponent(
    labels: readonly string[],
    external: readonly CanonKey[],
    rowIdsBuf: Int32Array,
    rowCount: number,
  ): number {
    const extLen = external.length;
    let extIds: Int32Array | null = null;
    if (extLen > 0) {
      extIds = new Int32Array(extLen);
      for (let i = 0; i < extLen; i++) extIds[i] = this.ensureKeyId(external[i]!);
    }
    this.scratch.clear();
    this.scratch.push(labels.length);
    for (let i = 0; i < labels.length; i++) this.scratch.push(this.strings.intern(labels[i]!));
    this.scratch.push(extLen);
    if (extIds !== null) {
      for (let i = 0; i < extLen; i++) this.scratch.push(extIds[i]!);
    }
    this.scratch.push(rowCount);
    for (let i = 0; i < rowCount; i++) this.scratch.push(rowIdsBuf[i]!);
    const cid = this.compTuples.intern(this.scratch.buf, 0, this.scratch.len);
    if (cid >= this.compsById.length) {
      const rows = rowCount === 0 ? EMPTY_ROWS : new Array<Int32Array>(rowCount); // detour-ok: fixed-arity component row tuple on hash-cons miss
      for (let i = 0; i < rowCount; i++) (rows as Int32Array[])[i] = this.rowsById[rowIdsBuf[i]!]!;
      const comp: CanonComponent = { labels, external, rows };
      this.compsById.push(comp);
      this.hashersByCompId.push(undefined);
      this.idByComp.set(comp, cid);
    }
    return cid;
  }

  hasherOf(cid: number): CanonHasher {
    let hash = this.hashersByCompId[cid];
    if (hash !== undefined) return hash;
    const comp = this.compsById[cid]!;
    hash = new CanonHasher();
    hash.word(comp.labels.length);
    for (let i = 0; i < comp.labels.length; i++) hash.text(comp.labels[i]!);
    hash.word(comp.external.length);
    for (let i = 0; i < comp.external.length; i++) {
      const child = comp.external[i]!;
      hash.word(child.hash.hi);
      hash.word(child.hash.lo);
    }
    hash.word(comp.rows.length);
    for (let i = 0; i < comp.rows.length; i++) hash.row(comp.rows[i]!);
    this.hashersByCompId[cid] = hash;
    return hash;
  }

  internKey(cid: number, root: number, group: number, tag: number, nominal: string, hash: CanonHash64): CanonKey {
    this.scratch.clear();
    this.scratch.push(cid);
    this.scratch.push(root);
    this.scratch.push(group);
    this.scratch.push(tag);
    this.scratch.push(this.strings.intern(nominal));
    this.scratch.push(hash.hi | 0);
    this.scratch.push(hash.lo | 0);
    const kid = this.keyTuples.intern(this.scratch.buf, 0, 7);
    if (kid >= this.keysById.length) {
      const key: CanonKey = { hash, group, nominal, tag, root, component: this.compsById[cid]! };
      this.keysById.push(key);
      this.idByKey.set(key, kid);
      return key;
    }
    return this.keysById[kid]!;
  }
}

const consPools = new WeakMap<TypeTable, CanonConsPool>(); // detour-ok: per-TypeTable hash-consing pool tied to TypeTable lifetime

function poolOf(table: TypeTable): CanonConsPool {
  let pool = consPools.get(table);
  if (pool === undefined) {
    pool = new CanonConsPool();
    consPools.set(table, pool);
  }
  return pool;
}

/** Serialize the exact tuple graph on demand. Interning the records removes incidental DAG sharing. */
export function printCanonKey(key: CanonKey): string {
  return printCanonKeys([key]).records;
}

/** The records that all `keys` reach, each once, and the number of the record of each key. */
export function printCanonKeys(keys: readonly CanonKey[]): { readonly records: string; readonly ids: readonly number[] } {
  const tuples = new IntTupleInterner();
  const words = new IntVec();
  const ids = new Map<CanonKey, number>();
  const records: string[] = [];
  const visit = (node: CanonKey): number => {
    const known = ids.get(node);
    if (known !== undefined) return known;
    const { labels, external, rows } = node.component;
    const children = external.map(visit);
    words.clear();
    words.push(node.group);
    words.push(node.tag);
    words.push(node.root);
    words.push(labels.length);
    for (const text of labels) {
      words.push(text.length);
      for (let i = 0; i < text.length; i++) words.push(text.charCodeAt(i));
    }
    words.push(children.length);
    for (const child of children) words.push(child);
    for (const row of rows) {
      words.push(row.length);
      for (const word of row) words.push(word);
    }
    const id = tuples.intern(words.buf, 0, words.len);
    if (id > records.length) records.push(words.buf.subarray(0, words.len).join(","));
    ids.set(node, id);
    return id;
  };
  const roots = keys.map(visit);
  return { records: records.join(";"), ids: roots };
}

export class CanonKeyRun {
  private readonly table: TypeTable;
  private readonly pool: CanonConsPool;
  private next = 0;
  private readonly index = new Map<LocalTypeId, number>(); // detour-ok: sparse Tarjan DFS index for visited subgraph
  private readonly low = new Map<LocalTypeId, number>(); // detour-ok: sparse Tarjan lowlink for visited subgraph
  private readonly on = new Set<LocalTypeId>(); // detour-ok: sparse Tarjan active-stack membership
  private readonly stack: LocalTypeId[] = [];
  /** Child entries of an entry, for Tarjan and for collecting external references. */
  private readonly kids = new Map<LocalTypeId, readonly LocalTypeId[]>(); // detour-ok: per-run child list cache for visited subgraph
  /** Keys that reach a slot not filled yet: valid in this run only. */
  private readonly tmp = new Map<LocalTypeId, CanonKey>(); // detour-ok: transient keys reaching unfilled slots
  private readonly words = new IntVec();
  private readonly singleRowBuf = new Int32Array(1);

  constructor(table: TypeTable) {
    this.table = table;
    this.pool = poolOf(table);
  }

  /** The key of an entry whose SCC is complete, or that was known before this run. */
  key(c: LocalTypeId): CanonKey {
    const cached = this.table.cachedCanonKey(c);
    if (cached !== undefined) return cached;
    if (this.table.isUnfilledSlot(c)) return unfilledCanonKey(c);
    const k = this.tmp.get(c);
    if (k !== undefined) return k;
    throw new Error(`TypeTable.canonKeyOf: entry ${c} has no key yet`);
  }

  private known(c: LocalTypeId): boolean {
    return c <= 0 || c >= this.table.size + 1 || this.table.cachedCanonKey(c) !== undefined || this.table.isUnfilledSlot(c) || this.tmp.has(c);
  }

  private volatile(c: LocalTypeId): boolean {
    return this.table.isUnfilledSlot(c) || this.tmp.has(c);
  }

  private children(v: LocalTypeId): readonly LocalTypeId[] {
    const hit = this.kids.get(v);
    if (hit !== undefined) return hit;
    const out = typeEntryChildren(this.table.getType(v)!);
    this.kids.set(v, out);
    return out;
  }

  strong(v: LocalTypeId): void {
    this.index.set(v, this.next);
    this.low.set(v, this.next);
    this.next++;
    this.stack.push(v);
    this.on.add(v);
    for (const c of this.children(v)) {
      if (this.known(c)) continue;
      if (!this.index.has(c)) {
        this.strong(c);
        this.low.set(v, Math.min(this.low.get(v)!, this.low.get(c)!));
      } else if (this.on.has(c)) {
        this.low.set(v, Math.min(this.low.get(v)!, this.index.get(c)!));
      }
    }
    if (this.low.get(v) !== this.index.get(v)) return;
    let i = this.stack.length - 1;
    while (this.stack[i] !== v) i--;
    const scc = this.stack.splice(i);
    for (const m of scc) this.on.delete(m);
    this.finish(scc);
  }

  private makeOrder(id: LocalTypeId, hash: CanonHash64): CanonOrder {
    const entry = this.table.getType(id)!;
    const tag = entry.tag;
    const nominal = tag === TY_CLASS || tag === TY_IFACE || tag === TY_ENUM ? entry.def :
      tag === TY_TPARAM || tag === TY_POLY_THIS ? entry.owner : undefined;
    const group = tag <= TY_WELLKNOWN_SYM || tag === TY_MACHINE ? 0 : tag === TY_UNION || tag === TY_INTERSECTION ? 3 : nominal === undefined ? 2 : 1;
    return { group, tag, nominal: nominal ?? "", hash };
  }

  private makeKey(id: LocalTypeId, cid: number, root: number): CanonKey {
    const entry = this.table.getType(id)!;
    const tag = entry.tag;
    const nominal = tag === TY_CLASS || tag === TY_IFACE || tag === TY_ENUM ? entry.def :
      tag === TY_TPARAM || tag === TY_POLY_THIS ? entry.owner : undefined;
    const group = tag <= TY_WELLKNOWN_SYM || tag === TY_MACHINE ? 0 : tag === TY_UNION || tag === TY_INTERSECTION ? 3 : nominal === undefined ? 2 : 1;
    const hash = this.pool.hasherOf(cid).finish(root);
    return this.pool.internKey(cid, root, group, tag, nominal ?? "", hash);
  }

  private finish(scc: readonly LocalTypeId[]): void {
    if (scc.length === 1) {
      const id0 = scc[0]!;
      const kids0 = this.children(id0);
      if (!kids0.includes(id0)) {
        this.finishSingle(id0, kids0);
        return;
      }
    }
    this.finishCyclic(scc);
  }

  private finishSingle(id: LocalTypeId, kids: readonly LocalTypeId[]): void {
    let onlyLabel: string | undefined;
    let labelSet: Set<string> | null = null;
    const words = this.words;
    words.clear();
    this.table.localCanonKey(
      id,
      words,
      (text) => {
        if (labelSet !== null) {
          labelSet.add(text);
        } else if (onlyLabel === undefined) {
          onlyLabel = text;
        } else if (onlyLabel !== text) {
          labelSet = new Set<string>(); // detour-ok: deduplicate >=2 property/symbol labels in SCC
          labelSet.add(onlyLabel);
          labelSet.add(text);
        }
        return 0;
      },
      ZERO_FN,
    );

    let labels: readonly string[];
    let labelFn: (text: string) => number;
    if (labelSet !== null) {
      const sorted = [...(labelSet as Set<string>)].sort(compareLex);
      const labelIds = new Map<string, number>(); // detour-ok: sorted label rank lookup for >=2 labels
      for (let i = 0; i < sorted.length; i++) labelIds.set(sorted[i]!, i);
      labels = sorted;
      labelFn = (text) => labelIds.get(text)!;
    } else if (onlyLabel !== undefined) {
      labels = [onlyLabel];
      labelFn = ZERO_FN;
    } else {
      labels = EMPTY_LABELS;
      labelFn = ZERO_FN;
    }

    const tableSize = this.table.size;
    let onlyExtId = 0 as LocalTypeId;
    let onlyExtKey: CanonKey | undefined;
    let outside: Map<LocalTypeId, CanonKey> | null = null;
    let volatile = false;
    for (let i = 0; i < kids.length; i++) {
      const child = kids[i]!;
      if (child <= 0 || child > tableSize) continue;
      if (outside !== null) {
        if (outside.has(child)) continue;
        outside.set(child, this.key(child));
        if (this.volatile(child)) volatile = true;
      } else if (onlyExtKey === undefined) {
        onlyExtId = child;
        onlyExtKey = this.key(child);
        if (this.volatile(child)) volatile = true;
      } else if (child !== onlyExtId) {
        outside = new Map<LocalTypeId, CanonKey>(); // detour-ok: deduplicate >=2 distinct external child TypeIds
        outside.set(onlyExtId, onlyExtKey);
        outside.set(child, this.key(child));
        if (this.volatile(child)) volatile = true;
      }
    }

    let external: readonly CanonKey[];
    if (outside !== null) {
      const extList: CanonKey[] = [];
      const externalIds = new Map<LocalTypeId, number>(); // detour-ok: external child LocalTypeId -> negative quotient index
      for (const [cid, ckey] of [...outside].sort((a, b) => compareCanonKeys(a[1], b[1]))) {
        const prev = extList[extList.length - 1];
        if (prev === undefined || compareCanonKeys(prev, ckey) !== 0) extList.push(ckey);
        externalIds.set(cid, -extList.length);
      }
      external = extList;
      words.clear();
      this.table.localCanonKey(id, words, labelFn, (child) => externalIds.get(child) ?? 0);
    } else if (onlyExtKey !== undefined) {
      external = [onlyExtKey];
      words.clear();
      this.table.localCanonKey(id, words, labelFn, (child) => (child === onlyExtId ? -1 : 0));
    } else {
      external = EMPTY_EXTERNALS;
      if (labelSet !== null) {
        words.clear();
        this.table.localCanonKey(id, words, labelFn, ZERO_FN);
      }
    }

    this.singleRowBuf[0] = this.pool.internRowBuf(words.buf, words.len);
    const cid = this.pool.internComponent(labels, external, this.singleRowBuf, 1);
    const key = this.makeKey(id, cid, 1);
    if (volatile) this.tmp.set(id, key);
    else this.table.cacheCanonKey(id, key);
  }

  private finishCyclic(scc: readonly LocalTypeId[]): void {
    const members = new Set(scc); // detour-ok: cyclic SCC membership test
    const labelSet = new Set<string>(); // detour-ok: cyclic SCC distinct label set
    const outside = new Map<LocalTypeId, CanonKey>(); // detour-ok: cyclic SCC distinct external child keys
    const words = this.words;
    let volatile = false;
    for (const id of scc) {
      words.clear();
      this.table.localCanonKey(id, words, (text) => { labelSet.add(text); return 0; }, ZERO_FN);
      for (const child of this.children(id)) {
        if (members.has(child) || child <= 0 || child > this.table.size || outside.has(child)) continue;
        outside.set(child, this.key(child));
        if (this.volatile(child)) volatile = true;
      }
    }
    const labels = labelSet.size === 0 ? EMPTY_LABELS : [...labelSet].sort(compareLex);
    const labelIds = new Map<string, number>(); // detour-ok: cyclic SCC sorted label rank lookup
    for (let i = 0; i < labels.length; i++) labelIds.set(labels[i]!, i);
    const external: CanonKey[] = [];
    const externalIds = new Map<LocalTypeId, number>(); // detour-ok: cyclic SCC external child LocalTypeId -> negative quotient index
    for (const [id, key] of [...outside].sort((a, b) => compareCanonKeys(a[1], b[1]))) {
      const prev = external[external.length - 1];
      if (prev === undefined || compareCanonKeys(prev, key) !== 0) external.push(key);
      externalIds.set(id, -external.length);
    }
    const label = (text: string): number => labelIds.get(text)!;
    // Intern each signature exactly, then rank the distinct tuples by content.
    // Keeping the previous colour first makes refinement split classes without
    // merging or reordering them. Insertion order never reaches the quotient.
    const tuples = new IntTupleInterner(scc.length);
    let colors = new Map<LocalTypeId, number>(); // detour-ok: cyclic SCC bisimulation partition colour map
    let count = 0;
    for (;;) {
      tuples.reset();
      const unique: { id: number; words: Int32Array; order: CanonOrder }[] = [];
      const byMember = new Map<LocalTypeId, number>(); // detour-ok: cyclic SCC member -> refined tuple id
      for (const id of scc) {
        words.clear();
        words.push(colors.get(id) ?? 0);
        this.table.localCanonKey(id, words, label, (child) => externalIds.get(child) ?? colors.get(child) ?? (members.has(child) ? 1 : 0));
        const tuple = tuples.intern(words.buf, 0, words.len);
        if (tuple > unique.length) {
          const row = words.toTrimmed();
          const hash = new CanonHasher();
          hash.row(row);
          unique.push({ id: tuple, words: row, order: this.makeOrder(id, hash.finish(0)) });
        }
        byMember.set(id, tuple);
      }
      if (unique.length === count) break;
      count = unique.length;
      unique.sort((a, b) => a.words[0]! - b.words[0]! || compareCanonOrder(a.order, b.order) || compareWords(a.words, b.words));
      const rank = new Int32Array(count + 1);
      for (let i = 0; i < count; i++) rank[unique[i]!.id] = i + 1;
      const nextColors = new Map<LocalTypeId, number>(); // detour-ok: cyclic SCC next bisimulation colour map
      for (const id of scc) nextColors.set(id, rank[byMember.get(id)!]!);
      colors = nextColors;
    }
    const rowIdBuf = new Int32Array(count);
    for (const id of scc) {
      const root = colors.get(id)!;
      if (rowIdBuf[root - 1] !== 0) continue;
      words.clear();
      this.table.localCanonKey(id, words, label, (child) => externalIds.get(child) ?? colors.get(child) ?? 0);
      rowIdBuf[root - 1] = this.pool.internRowBuf(words.buf, words.len);
    }
    const cid = this.pool.internComponent(labels, external.length === 0 ? EMPTY_EXTERNALS : external, rowIdBuf, count);
    for (const id of scc) {
      const root = colors.get(id)!;
      const key = this.makeKey(id, cid, root);
      if (volatile) this.tmp.set(id, key);
      else this.table.cacheCanonKey(id, key);
    }
  }
}
