// m3-string-builder: a string only accumulated with `s += x` in a loop becomes a buffer. This checks that both the rewritten shapes and the non-rewritten counterexamples match JS:
// plain accumulation, two += in one iteration, non-empty initial value, non-ASCII, nested loops; s read in the loop, captured by a closure, a loop with break,
// a loop inside try whose catch reads s, and reading other strings after an exception thrown in the loop left the function.

function basic(n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) s += String.fromCharCode(97 + (i % 26));
  return s;
}

function twice(n: number): string {
  let s = "start:";
  for (let i = 0; i < n; i++) {
    s += i;
    s += ",";
  }
  return s;
}

function wide(n: number): string {
  let s = "é";
  for (let i = 0; i < n; i++) s += i % 2 === 0 ? "日" : "a";
  return s;
}

function nested(n: number): string {
  let out = "";
  for (let i = 0; i < n; i++) {
    let row = "";
    for (let j = 0; j <= i; j++) row += j;
    out += row + "|";
  }
  return out;
}

// counterexample: s is read inside the loop
function readInside(n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) {
    if (s.length > 3) s += "!";
    s += "x";
  }
  return s;
}

// counterexample: s is captured by a closure
function captured(n: number): string {
  let s = "";
  const peek = (): number => s.length;
  let seen = 0;
  for (let i = 0; i < n; i++) {
    s += "ab";
    seen += peek();
  }
  return s + seen;
}

// counterexample: break (two exits)
function withBreak(n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) {
    if (i === 5) break;
    s += i;
  }
  return s;
}

// counterexample: the loop is inside try and catch reads s at the throw
function inTry(n: number): string {
  let s = "";
  try {
    for (let i = 0; i < n; i++) {
      if (i === 4) throw new Error("stop");
      s += i;
    }
  } catch (e) {
    return "caught:" + s;
  }
  return s;
}

// throwing in a rewritten loop: the exception leaves the function and s is unreadable; the caller sees only the exception
function throwsOut(n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) {
    if (i === 3) throw new Error("out at " + i);
    s += i;
  }
  return s;
}

// counterexample: the concatenation precedes the exit branch, so s on loop exit lacks this iteration's segment
function sepFirst(xs: string[]): string {
  let s = "";
  let i = 0;
  const n = xs.length;
  for (;;) {
    const sep = s + ",";
    if (i >= n) return s;
    s = sep + xs[i++];
  }
}

let caught = "";
try {
  throwsOut(10);
} catch (e) {
  caught = (e as Error).message;
}
const b = basic(300);
console.log(b.length, b.slice(0, 30), b.slice(-5));
console.log(twice(5), wide(5), wide(5).length, nested(4));
console.log(readInside(6), captured(3), withBreak(10), inTry(10), caught);
console.log(basic(0) === "", twice(0), basic(1), sepFirst(["a", "b"]), sepFirst([]));
