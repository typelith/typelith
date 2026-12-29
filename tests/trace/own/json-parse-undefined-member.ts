// JSON.parse<T>: a required member whose type admits undefined (`T | undefined`, not `?:`) accepts an absent key.
// The required-member check (F44, 254b1227c) only looked at the member's descriptor; the frontend drops undefined from
// union descriptors (`string | undefined` is the one-member union of string), so it rejected such members with
// "JSON.parse: expected string | undefined, got undefined" (the platform-channel twins hit it for an option<string> reply field).
interface Photo { caption: string | undefined; size: number }
const p = JSON.parse<Photo>('{"size":4}');
console.log(p.caption === undefined, p.size);
const q = JSON.parse<Photo>('{"size":5,"caption":"photo"}');
console.log(q.caption, q.size);
interface Wide { v: number | string | undefined; n: null | undefined; u: unknown }
const w = JSON.parse<Wide>("{}");
console.log(w.v, w.n, w.u);
const ws = JSON.parse<Wide>('{"v":"s","n":null,"u":[1]}');
console.log(ws.v, ws.n, ws.u);
interface Nested { inner: { label: string | undefined } }
console.log(JSON.parse<Nested>('{"inner":{}}').inner.label);
