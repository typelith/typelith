// union and symmetricDifference call keys() of their argument before they copy the set.
function like(change: () => void, values: number[]): ReadonlySetLike<number> {
  return { size: values.length, has: x => values.includes(x), keys: () => {
    change();
    return values.values();
  } };
}
const a = new Set([1, 2, 3]);
console.log(a.union(like(() => a.add(50), [2])));
const b = new Set([1, 2, 3]);
console.log(b.symmetricDifference(like(() => b.delete(1), [2, 9])));
const c = new Set([1, 2, 3]);
console.log(c.difference(like(() => c.add(4), [2])), c);
const d = new Set([1, 2, 3]);
console.log(d.intersection(like(() => d.delete(2), [2, 3])), d);
