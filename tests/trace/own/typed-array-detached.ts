// A view whose buffer was handed to a stream: ValidateTypedArray fails before any callback; the getters answer 0.
const make = (): Uint8Array => new Uint8Array(new ArrayBuffer(8), 3, 2);
function detach(view: Uint8Array): Uint8Array {
  new ReadableStream<Uint8Array>({ type: "bytes", start(c) { (c as ReadableByteStreamController).enqueue(view); } });
  return view;
}
let calls = 0;
const f = (): number => { calls++; return 0; };
const methods: [string, (v: Uint8Array) => unknown][] = [
  ["at", (v) => v.at(0)], ["copyWithin", (v) => v.copyWithin(0, 0)], ["entries", (v) => v.entries()], ["every", (v) => v.every(() => f() === 0)], ["fill", (v) => v.fill(0)],
  ["filter", (v) => v.filter(() => f() === 0)], ["find", (v) => v.find(() => f() === 0)], ["findIndex", (v) => v.findIndex(() => f() === 0)], ["findLast", (v) => v.findLast(() => f() === 0)],
  ["findLastIndex", (v) => v.findLastIndex(() => f() === 0)], ["forEach", (v) => v.forEach(f)], ["includes", (v) => v.includes(1, 0)], ["indexOf", (v) => v.indexOf(1, 0)],
  ["join", (v) => v.join("-")], ["keys", (v) => v.keys()], ["lastIndexOf", (v) => v.lastIndexOf(1, 0)], ["map", (v) => v.map(f)], ["reduce", (v) => v.reduce(f, 0)],
  ["reduceRight", (v) => v.reduceRight(f, 0)], ["reverse", (v) => v.reverse()], ["set", (v) => v.set([])], ["setTo1", (v) => v.set([1])], ["setView", (v) => v.set(new Uint8Array(0))], ["slice", (v) => v.slice(0)], ["some", (v) => v.some(() => f() === 0)],
  ["sort", (v) => v.sort(f)], ["subarray", (v) => v.subarray(0)], ["toReversed", (v) => v.toReversed()], ["toSorted", (v) => v.toSorted()], ["toString", (v) => v.toString()],
  ["values", (v) => v.values()], ["with", (v) => v.with(0, 1)], ["spread", (v) => [...v].length],
];
for (const [name, run] of methods) {
  const view = detach(make());
  calls = 0;
  try { const r = run(view); console.log(name, "returned", r === view ? "itself" : JSON.stringify(r), calls); }
  catch (e) { console.log(name, (e as Error).name, calls); }
}
let visited = 0;
make().forEach((value: unknown, i, view) => {
  if (i === 0) detach(view);
  else if (value !== undefined) throw new Error("detached indexed read");
  visited++;
});
if (visited !== 2) throw new Error("lost index after detach");
const gone = detach(make());
console.log(gone.byteOffset, gone.byteLength, gone.length, gone.buffer.byteLength, gone[0], Object.keys(gone).length, new Uint8Array(4).subarray(4).byteOffset);
// empty, but not detached
const empty = new Uint8Array(new ArrayBuffer(8), 3, 0);
console.log(empty.byteOffset, empty.includes(1), JSON.stringify(empty.join()), empty.reverse() === empty, empty.slice().length, empty.at(0));
