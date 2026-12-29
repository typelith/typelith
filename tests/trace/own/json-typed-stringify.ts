// The same values through static and erased value types, compared to Node.
type Child = { n?: number | undefined; text?: string | undefined };
type Item = { id: number; name: string; tags: string[]; child?: Child; skip?: unknown };
function erased(value: unknown): string | undefined { return JSON.stringify(value); }
function compare(value: Item): void {
  const direct = JSON.stringify(value);
  const generic = erased(value);
  if (direct !== generic) throw new Error('writer mismatch: ' + direct + ' / ' + generic);
  console.log(direct);
}
const strings = ['', 'clean ASCII run '.repeat(100), 'a"b\\c\n\r\t\b\f\u0000', 'é中😀', '\ud800', '\udc00', '\ud800\ud800\udc00\udc00'];
for (const s of strings) {
  compare({ id: -0, name: s, tags: [s, 'plain'], child: { n: NaN, text: s }, skip: undefined });
  compare({ id: Infinity, name: s, tags: [], child: {} });
}
compare({ id: -Infinity, name: 'missing', tags: [], skip: () => 1 });
const extra = { tags: ['z'], name: 'reordered', id: 2, child: { text: 'nested', n: 4 }, extra: 8 };
compare(extra);
const widened = { id: 3, name: 'extra', tags: [], child: { n: 1, text: 'x', extra: true }, extra: 7 };
compare(widened);
const items: Item[] = [widened, extra, { id: 1, name: 'plain', tags: [] }];
console.log(JSON.stringify(items));
console.log(erased(items));
const nums = [NaN, Infinity, -Infinity, -0, 0.1, 1e21, 1e-7];
console.log(JSON.stringify(nums)); console.log(erased(nums));
const mixed: unknown[] = [undefined, () => 1, NaN, -0, { a: undefined, b: () => 2, c: 3 }];
console.log(JSON.stringify(mixed)); console.log(erased(mixed));
const numeric = { '10': 'ten', '2': 'two', a: 1, '01': 'one' };
console.log(JSON.stringify(numeric)); console.log(erased(numeric));
const changing = { id: 1, name: 'before', tags: ['x'], toJSON(key: string): unknown {
  return { id: 'changed type', name: key, tags: [1, null] };
} };
console.log(JSON.stringify(changing)); console.log(erased(changing));
const nestedToJSON = { id: 1, name: 'nested', tags: [], child: { n: 2, toJSON(key: string): unknown { return { key, n: 9 }; } } };
compare(nestedToJSON);
let calls = 0;
const counted = { toJSON(key: string): unknown { calls++; return { key, n: calls }; } };
console.log(JSON.stringify(counted), calls);
console.log(erased(counted), calls);
// Optional shape at every level, including explicit undefined.
for (let i = 0; i < 4; i++) {
  const child: Child = i === 0 ? {} : i === 1 ? { n: undefined } : i === 2 ? { text: 'x' } : { text: undefined, n: 2 };
  compare({ id: i, name: 'optional', tags: [], child });
}
type Cycle = { n: number; next?: Cycle };
const cycle: Cycle = { n: 1 }; cycle.next = cycle;
try { JSON.stringify(cycle); } catch (e) { if (e instanceof Error) console.log(e.name, e.message); }
try { erased(cycle); } catch (e) { if (e instanceof Error) console.log(e.name, e.message); }
console.log(JSON.stringify(items, (k, v) => k === 'id' ? 5 : v, 2));

// Hide toJSON behind a structural view: the returned object has the exact same
// keys, but different value kinds. Typed leaf writers must accept that change.
type View = { id: number; name: string; tags: string[] };
function view(v: View): void { console.log(JSON.stringify(v)); console.log(erased(v)); }
view(changing);
compare({ id: 5, name: 'function member', tags: [], child: {}, skip: () => 1 });
// Keys requiring compile-time escaping, followed by ASCII in a widened buffer.
const escapedKeys = { 'a"b': '中', 'line\nkey': 'ASCII', '中': '\udc00', '\\': 'end' };
console.log(JSON.stringify(escapedKeys)); console.log(erased(escapedKeys));
