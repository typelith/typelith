// array-keep-storage: in one program some copies are provable and some are not. Split by call site: unprovable sites call the
// keep = false clone of Array$slice (reference storage) and the other sites keep the receiver's f64 storage, so they do not drag each other down (--mir-stats: keep-storage on, split >= 1).
// Both clones behave like Node.

function sum(xs: number[]): number {
  let s = 0;
  for (let i = 0; i < xs.length; i++) s += xs[i]!;
  return s;
}

const a: number[] = [1, 2, 3, 4];
a.push(5);

// provable: used only through number[] views
const good = a.slice(1);
good.push(6);
good.reverse();
console.log("good", good.join(","), sum(good), sum(a));

// unprovable: a string written through an unknown[] view, length grown through a wide view
const wide = a.slice(2) as unknown[];
wide.push("x");
wide.length = 6;
console.log("wide", wide.length, wide.join(","), wide[5] === undefined);

// sentinel of a remainder array (the bigjs style): undefined written into a copy of (number | undefined)[]
const rem: (number | undefined)[] = a.slice(0, 2);
rem.push(undefined);
rem.shift();
console.log("rem", rem.length, rem.join(","), rem[1] === undefined);

// two call sites in one function, one provable and one not
function both(xs: number[]): number {
  const keep = xs.slice();
  keep.push(10);
  const loose = xs.slice() as unknown[];
  loose.push(true);
  return sum(keep) + loose.length;
}
console.log("both", both(a), both(good));

// a provable copy joins a literal in a loop
let acc: number[] = [0];
for (let i = 0; i < 20; i++) {
  const next = acc.slice();
  next.push(i);
  acc = next.length > 5 ? next.slice(1) : next;
}
console.log("loop", acc.join(","), sum(acc));
