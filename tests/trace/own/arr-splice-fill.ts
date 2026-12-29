// splice, fill and lastIndexOf.
const a = [0, 1, 2, 3, 4, 5];
const removed = a.splice(1, 2);
console.log(removed.join(","), a.join(","));
a.splice(2, 0, 10, 11);
console.log(a.join(","));
const tail = a.splice(4);
console.log(tail.join(","), a.join(","));
a.splice(-1, 1, 99);
console.log(a.join(","));
const f = [1, 2, 3, 4, 5];
f.fill(0, 1, 3);
console.log(f.join(","));
f.fill(7);
console.log(f.join(","));
const z: number[] = [0, 0, 0, 0];
z.fill(9, -2);
console.log(z.join(","));
