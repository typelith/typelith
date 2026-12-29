// release regression: arithmetic guarded in a loop that runs 0 times, with an operand that is a Value possibly undefined (a global read out of bounds),
// must not be hoisted to the preheader by M3 (M4 would insert a checked unbox there and throw TypeError), and a newly created preheader must not lose the try's handler block.
const xs: number[] = [];
const first = xs[0];
let acc = 0;
try {
  for (let i = 0; i < 3; i++) {
    if (xs.length > 0) acc += first! + 1;
  }
  console.log("acc", acc);
} catch (e) {
  console.log("caught", e instanceof TypeError);
}

const ys: number[] = [];
const g = ys[0];
function zeroTrip(n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) s += g! * 2;
  return s;
}
console.log("zero-trip", zeroTrip(0));

function tryInLoop(n: number): number {
  let hits = 0;
  for (let i = 0; i < n; i++) {
    try {
      if (i === 1) throw new Error("x");
      hits += 1;
    } catch {
      hits += 10;
    }
  }
  return hits;
}
console.log("try-in-loop", tryInLoop(3));

// Each handler must clear the pending slot before a nested throw or rethrow.
const marker = { id: 1 };
function rethrow(value: unknown): void {
  try {
    throw value;
  } catch (outer) {
    try {
      throw undefined;
    } catch (inner) {
      if (inner !== undefined) throw inner;
    }
    throw outer;
  }
}
for (const value of [marker, undefined, marker]) {
  try {
    rethrow(value);
  } catch (e) {
    console.log("rethrown", e === value);
  }
}
