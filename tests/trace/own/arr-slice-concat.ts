// slice and concat produce new arrays.
const a = [1, 2, 3, 4, 5];
console.log(a.slice(1, 3).join(","), a.slice(-2).join(","), a.slice().join(","), a.slice(3, 1).length);
console.log(a.slice(-100, 2).join(","), a.slice(2, 100).join(","));
const b = a.slice();
b[0] = 99;
console.log(a[0], b[0]);
const c = a.concat([6, 7], [8]);
console.log(c.join(","), a.length);
console.log([1].concat(2, [3, 4]).join(","));
const empty: number[] = [];
console.log(empty.concat(empty).length);
