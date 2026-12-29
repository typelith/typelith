// Pattern sources stay fixed; assignment references precede reads and defaults.
const log: string[] = [];
class RecordValue {
  a: RecordValue;
  b: number;
  constructor(b: number) { this.a = this; this.b = b; }
}
class Source {
  get a(): number | undefined { log.push("get"); return undefined; }
}
class Sink {
  set x(v: number) { log.push("set:" + v); }
}
function defaultValue(): number { log.push("default"); return 3; }
function sink(): Sink { log.push("receiver"); return new Sink(); }
function index(): number { log.push("index"); return 0; }
function flush(): void { console.log(log.join(" ")); log.length = 0; }
function main(): void {
  let s = new RecordValue(1);
  s.a = new RecordValue(7);
  const original = s;
  let x = 0;
  let y = 0;
  const result = ({ b: x, a: s, b: y } = s);
  console.log(x, y, s.b, result === original);

  let values: [number, number] = [1, 2];
  let second = 0;
  [values[0], second] = values;
  console.log(values, second);
  // Nested patterns must also snapshot their own sources.
  let nested = new RecordValue(4);
  nested.a = new RecordValue(8);
  ({ child: { b: x, a: nested, b: y } } = { child: nested });
  console.log(x, y, nested.b);
  // Snapshot identity, while preserving observable mutations of that object.
  const alias: [number, number, number] = [1, 2, 3];
  [alias[1], alias[0], second] = alias;
  console.log(alias, second);

  ({ a: sink().x = defaultValue() } = new Source());
  flush();
  const array = [0];
  [array[index()] = defaultValue()] = [];
  console.log(array);
  flush();
  // A throwing reference must suppress both the getter and the default.
  function bad(): Sink { log.push("throw-reference"); throw new Error("reference"); }
  try { ({ a: bad().x = defaultValue() } = new Source()); }
  catch (e) { log.push("caught"); }
  flush();
  ({ a: sink().x = defaultValue() } = { a: 5 });
  flush();
  // Runtime write templates (array length and typed-array indexing) obey the same order.
  const lengths = [1, 2, 3, 4];
  function lengthTarget(): number[] { log.push("length-receiver"); return lengths; }
  ({ a: lengthTarget().length = defaultValue() } = new Source());
  console.log(lengths);
  flush();
  const bytes = new Uint8Array(1);
  function byteTarget(): Uint8Array { log.push("byte-receiver"); return bytes; }
  ({ a: byteTarget()[index()] = defaultValue() } = new Source());
  console.log(bytes[0]);
  flush();
  // The receiver and index must be captured before a default changes them.
  let dst = [0];
  const oldDst = dst;
  [dst[0] = (dst = [9], 6)] = [];
  console.log(oldDst, dst);
  let i = 0;
  const indexed = [0, 0];
  [indexed[i] = (i = 1, 7)] = [];
  console.log(indexed, i);
}
main();
