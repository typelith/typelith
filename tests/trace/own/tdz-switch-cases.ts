// TDZ between switch clauses. Every entry into the switch creates new bindings (the second round of an outer loop throws again); jumping past a declaration into a later clause
// and reading or writing the binding declared earlier throws ReferenceError; falling through the declaration initializes it; closures built before the declaration in a clause are checked too.
function run(k: number): string {
  switch (k) {
    case 0: let a = "a0";
    case 1: a = "a1"; return a;
    case 2: const b = 2;
    case 3: { const rb = (): number => b; return "b" + rb(); }
    case 4: { const f = (): number => c; let c = 4; return "c" + f(); }
    case 5: { const g = (): number => d; const r = g(); let d = 5; return "d" + r; }
    default: return "none";
  }
}

for (let round = 0; round < 2; round++) {
  for (let k = 0; k <= 6; k++) {
    try {
      console.log(round, k, run(k));
    } catch (e) {
      console.log(round, k, e instanceof ReferenceError, (e as Error).message);
    }
  }
}

function count(n: number): number {
  let hits = 0;
  for (let i = 0; i < n; i++) {
    switch (i % 3) {
      case 0: let t = i;
      case 1: try { t = i; hits += t; } catch (e) { hits -= 1; } break;
      default: hits += 100;
    }
  }
  return hits;
}
console.log("count", count(30));
