// for-of over the iterator protocol: an item whose static type is an array is indexed by a variable (the item must reach
// the loop variable with its static type, not as an unknown).
function* gen(): Generator<number[]> {
  yield [1, 2];
  yield [3, 4, 5];
}
const set = new Set<number[]>([[1, 2], [10]]);
const map = new Map<string, readonly string[]>([["a", ["bb", "c"]], ["d", ["eee"]]]);
let n = 0;
for (const a of gen()) for (let i = 0; i < a.length; i++) n += a[i]!;
for (const a of set) for (let i = 0; i < a.length; i++) n += a[i]!;
for (const a of set.values()) for (let i = 0; i < a.length; i++) n += a[i]! * 2;
console.log(n);
let len = 0;
for (const deps of map.values()) for (let i = 0; i < deps.length; i++) len += deps[i]!.length;
console.log(len);
let last: number[] = [];
for (last of set) if (last[0] === 10) break;
console.log(last.length, last[0]);
