// ECMA-262 CreatePerIterationEnvironment matrix for let / const loop bindings captured by closures.
function copyOnNext(): void {
  // The closure mutates its own iteration's `i`; the next iteration starts from the (mutated) value.
  const fns: (() => number)[] = [];
  for (let i = 0; i < 6; i++) {
    fns.push(() => ++i);
    if (i === 1) fns[1]!();
  }
  console.log("copy-on-next", fns.map(f => f()).join(","));
}

function bodyMutate(): void {
  const seen: number[] = [];
  for (let i = 0; i < 6; i++) {
    const inc = () => { i += 2; };
    inc();
    seen.push(i);
  }
  console.log("body-mutate", seen.join(","));
}

function initOwnCell(): void {
  // Closures from the initializer keep the pre-copy cell: writes to them never reach the loop variable.
  let calls = 0;
  const seen: number[] = [];
  for (let i = 0, bump = () => { i += 10; calls++; return i; }; i < 3; i++) {
    seen.push(i);
    if (i === 1) bump();
  }
  console.log("init-own-cell", seen.join(","), calls);
}

function updateClause(): void {
  const fns: (() => number)[] = [];
  for (let i = 0; i < 3; fns.push(() => i), i++) {}
  console.log("update-closure", fns.map(f => f()).join(","));
}

function testClause(): void {
  const fns: (() => number)[] = [];
  for (let i = 0; (fns.push(() => i), i < 3); i++) {}
  console.log("test-closure", fns.map(f => f()).join(","));
}

function labeledContinue(): void {
  const fns: (() => number)[] = [];
  outer: for (let i = 0; i < 4; i++) {
    fns.push(() => i);
    for (let j = 0; j < 3; j++) {
      if (j === 1) continue outer;
      fns.push(() => i * 10 + j);
    }
  }
  console.log("labeled-continue", fns.map(f => f()).join(","));
}

function continueBreak(): void {
  const fns: (() => number)[] = [];
  for (let i = 0; i < 10; i++) {
    fns.push(() => i);
    if (i % 2 === 0) continue;
    if (i > 5) break;
  }
  console.log("continue-break", fns.map(f => f()).join(","));
}

function forOfForIn(): void {
  const a: (() => string)[] = [];
  for (const x of ["p", "q", "r"]) a.push(() => x);
  for (let x of ["s", "t"]) { a.push(() => x); x += "!"; }
  for (const k in { u: 1, v: 2 }) a.push(() => k);
  for (let k in { w: 1, y: 2 }) { a.push(() => k); k += "?"; }
  console.log("for-of-in", a.map(f => f()).join(","));
}

function nested(): void {
  const fns: (() => string)[] = [];
  for (let i = 0; i < 2; i++) {
    for (let j = 0; j < 2; j++) fns.push(() => `${i}${j}`);
  }
  console.log("nested", fns.map(f => f()).join(","));
}

function switchInLoop(): void {
  const fns: (() => number)[] = [];
  for (let i = 0; i < 3; i++) {
    switch (i) {
      case 1: fns.push(() => i * 100); break;
      default: fns.push(() => i);
    }
  }
  console.log("switch-in-loop", fns.map(f => f()).join(","));
}

async function asyncAfter(): Promise<void> {
  const ps: Promise<number>[] = [];
  for (let i = 0; i < 3; i++) {
    ps.push(new Promise<number>(res => { Promise.resolve().then(() => res(i)); }));
    ps.push((async () => { await null; return i * 10; })());
  }
  for (const c = [7, 8][0]!; ps.length < 7;) ps.push(Promise.resolve(c));
  console.log("async-after", (await Promise.all(ps)).join(","));
}

// A binding that is never written after its initializer keeps its value in every iteration copy.
function invariant(): void {
  const fns: (() => number)[] = [];
  const arr = [5, 6, 7];
  for (let i = 0, n = arr.length, k = n * 2; i < n; i++) fns.push(() => n + k + i);
  console.log("invariant", fns.map(f => f()).join(","));
}

// ...and the converse: written in the body (after capture), in the update clause, or through a closure.
function writtenLater(): void {
  const fns: (() => number)[] = [];
  for (let i = 0, n = 3; i < n; i++) {
    fns.push(() => n);
    n += 0;
  }
  const g: (() => number)[] = [];
  for (let i = 0, n = 1; i < 3; i++, n *= 2) g.push(() => n);
  const h: (() => number)[] = [];
  for (let i = 0, n = 1; i < 3; i++) { h.push(() => n); n += 1; }
  const w: (() => number)[] = [];
  for (let i = 0, n = 1, set = () => { n = 99; }; i < 2; i++) { w.push(() => n); if (i === 0) set(); }
  console.log("written-later", fns.map(f => f()).join(","), g.map(f => f()).join(","), h.map(f => f()).join(","), w.map(f => f()).join(","));
}

// Forward capture of a later head binding (TDZ): initialised when the closure runs.
function forwardCapture(): void {
  const fns: (() => number)[] = [];
  for (let f = () => n, n = 4, i = 0; i < 2; i++) fns.push(f);
  console.log("forward-capture", fns.map(f => f()).join(","));
}

copyOnNext();
bodyMutate();
initOwnCell();
updateClause();
testClause();
labeledContinue();
continueBreak();
forOfForIn();
nested();
switchInLoop();
invariant();
writtenLater();
forwardCapture();
asyncAfter().then(() => console.log("done"));
