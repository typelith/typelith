// TDZ of capture boxes: closures, literal class members and other switch clauses built before a declaration that read or write the local throw ReferenceError before the declaration runs
// (same message as V8) and read the value after; numbers, booleans, objects and nullable types go through the TDZ hole; a declaration without initializer (`let n: number;`) reads undefined before the first write.
function check(name: string, f: () => unknown): void {
  try {
    console.log(name, f());
  } catch (e) {
    console.log(name, e instanceof ReferenceError, (e as Error).message);
  }
}

function numbers(): void {
  const read = (): number => n * 2;
  const write = (): void => { n = 7; };
  check("num read before", read);
  check("num write before", () => { write(); return n; });
  let n = 1;
  check("num read after", read);
  write();
  check("num after write", read);
  let total = 0;
  for (let i = 0; i < 1000; i++) total += read();
  console.log("num hot", total);
}
numbers();

function others(): void {
  const show = (): string => `${flag} ${obj.k} ${maybe ?? "none"} ${list.length}`;
  check("mixed before", show);
  const flag = true;
  const obj = { k: "v" };
  const maybe: string | null = null;
  const list = [1, 2, 3];
  check("mixed after", show);
}
others();

// the right side is evaluated before the write: its side effects happen, then ReferenceError is thrown
function rhsFirst(): void {
  const log: string[] = [];
  const assign = (): void => { late = (log.push("rhs"), 5); };
  check("rhs first", () => { assign(); return late; });
  console.log("log", log.join(","));
  let late = 0;
  assign();
  console.log("late", late);
}
rhsFirst();

// bindings that members of a literal class (object literal with getter) see initialized only after the literal is evaluated
function literal(): void {
  const o = {
    base: 1,
    get total(): number { return this.base + extra; },
  };
  check("literal before", () => o.total);
  const extra = 41;
  check("literal after", () => o.total);
}
literal();

// other switch clauses: entering a later clause past the declaration makes reads and writes throw; falling through the declaration initializes; closures and literal classes in clauses are checked the same
function sw(k: number): string {
  switch (k) {
    case 0: let a = 10;
    case 1: { const f = (): number => a + 1; return "f" + f(); }
    case 2: { const o = { get v(): number { return a * 3; } }; return "o" + o.v; }
    case 3: a = 4; return "a" + a;
    default: return "none";
  }
}
for (let k = 0; k <= 4; k++) check("switch " + k, () => sw(k));

// declaration without initializer: the box written by a closure holds undefined before the first write
function unassigned(): void {
  let n: number;
  const set = (v: number): void => { n = v; };
  const get = (): number => n;
  set(3);
  console.log("unassigned", get() + 1);
}
unassigned();

// each entry of the scope is a new binding: every loop iteration starts in the TDZ
for (let i = 0; i < 3; i++) {
  const read = (): number => v;
  check("loop " + i, read);
  const v = i * 10;
  check("loop after " + i, read);
}
