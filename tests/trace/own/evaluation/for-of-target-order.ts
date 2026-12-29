// for-of over an array reads the element before it evaluates the object and the key it is written to.
const src = [1], dst = [0];
function key() { src[0] = 9; return 0; }
for (dst[key()] of src) {}
console.log(dst[0]);
// property receiver that mutates the source
const src2 = [1, 2], box = { v: 0 };
const seen: number[] = [];
function recv() { src2[0] = 100; src2[1] = 200; return box; }
for (recv().v of src2) seen.push(box.v);
console.log(seen.join(","));
// separate arrays, no aliasing: only the order of calls is visible
const log: string[] = [];
const src3 = { get first() { log.push("get"); return 5; } };
const out = [0];
function k2() { log.push("key"); return 0; }
for (out[k2()] of [src3.first]) {}
console.log(log.join(","), out[0]);
// no round, no target
for (dst[key()] of [] as number[]) {}
console.log(src.length, dst.join());
export {};
