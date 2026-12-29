// A failed checked `!` on the result of a generic function is a catchable TypeError, also when the callee is
// inlined and its `null` / `undefined` constant reaches the use directly (fuzz 00-trap-26: it was a wasm trap).
function fzOpt<T>(b: boolean, v: T): T | null {
  return b ? v : null;
}
function fzUndef<T>(b: boolean, v: T): T | undefined {
  return b ? v : undefined;
}
function fzNull<T>(v: T): T | null {
  return null;
}
function fzId<T>(v: T): T {
  return v;
}
function fzT(f: () => string): string {
  try {
    return f();
  } catch (e) {
    return "!" + (e instanceof Error ? e.name : typeof e);
  }
}
class P {
  constructor(public x: number) {}
  name(): string { return "P" + this.x; }
}
interface Named { name(): string; }

// string
console.log(fzT((): string => fzOpt<string>(fzId(false), "ab")!.toUpperCase()));
console.log(fzT((): string => fzOpt<string>(fzId(true), "ab")!.toUpperCase()));
console.log(fzT((): string => fzOpt<string>(false, "ab")!.toUpperCase()));
console.log(fzT((): string => fzUndef<string>(false, "ab")!.toUpperCase()));
console.log(fzT((): string => fzUndef<string>(true, "ab")!.toUpperCase()));
console.log(fzT((): string => fzNull<string>("ab")!.toUpperCase()));
console.log(fzT((): string => "" + fzOpt<string>(false, "ab")!.length));
// class instance: method call and field read
console.log(fzT((): string => fzOpt<P>(false, new P(1))!.name()));
console.log(fzT((): string => fzOpt<P>(true, new P(1))!.name()));
console.log(fzT((): string => "" + fzOpt<P>(false, new P(2))!.x));
console.log(fzT((): string => "" + fzUndef<P>(false, new P(2))!.x));
console.log(fzT((): string => fzNull<P>(new P(3))!.name()));
// interface
console.log(fzT((): string => fzOpt<Named>(false, new P(4))!.name()));
console.log(fzT((): string => fzUndef<Named>(false, new P(4))!.name()));
// array
console.log(fzT((): string => "" + fzOpt<number[]>(false, [1, 2])!.length));
console.log(fzT((): string => fzOpt<string[]>(false, ["a"])!.join("-")));
console.log(fzT((): string => fzOpt<string[]>(true, ["a", "b"])!.join("-")));
// number receivers
console.log(fzT((): string => fzOpt<number>(false, 1.5)!.toFixed(1)));
console.log(fzT((): string => fzOpt<number>(true, 1.5)!.toFixed(1)));
// through a local and nested generic calls
console.log(fzT((): string => {
  const s = fzId(fzOpt<string>(false, "cd"));
  return s!.toLowerCase();
}));
console.log(fzT((): string => fzId(fzId(fzNull<string>("cd")))!.toLowerCase()));
// not in a closure: the try is in the same function
function direct(b: boolean): string {
  try {
    return fzOpt<string>(b, "ef")!.toUpperCase();
  } catch (e) {
    return "caught:" + (e instanceof TypeError);
  }
}
console.log(direct(false), direct(true));
