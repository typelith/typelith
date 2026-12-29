// opt-param-nonnull: after a number (or boolean) is widened to `T | undefined` / `T | null`, the null test folds to a constant and the boxing is removed.
// Hits: an optional parameter for which every call site passes a number (narrowed to number); `??`, `== null`, local widening, optional boolean parameters.
// Must not hit: a call site passing fewer arguments (the parameter really is undefined), explicit undefined / null, the function passed around as a value, methods called through the dispatch table,
// default arguments that apply only to undefined (null does not trigger them).

function sub(s: string, start: number, end?: number): string {
  let b = s.length;
  if (end !== undefined) b = end;
  return s.slice(start, b);
}

function pick(x?: number): number {
  return x ?? -1;
}

function loose(x?: number): string {
  return x == null ? "nullish" : "num " + x;
}

function flag(on?: boolean): string {
  if (on === undefined) return "unset";
  return on ? "on" : "off";
}

// a call site omits the argument: the union of the parameter includes undefined
function partial(x?: number): number {
  if (x === undefined) return 100;
  return x + 1;
}

// explicit undefined / null
function maybe(x: number | undefined): string {
  return x === undefined ? "undef" : "n" + x;
}

function orNull(x: number | null): string {
  return x === null ? "null" : "n" + x;
}

// default argument: only undefined triggers it
function dflt(x: number | null = 7): string {
  return x === null ? "null" : "v" + x;
}

function dfltNum(x: number = 3): number {
  return x * 2;
}

// passed around as a value (open-world callers)
function escaped(x?: number): string {
  return x === undefined ? "esc-undef" : "esc-" + x;
}

class Base {
  get(k?: number): string {
    return k === undefined ? "base-undef" : "base-" + k;
  }
}

class Derived extends Base {
  override get(k?: number): string {
    return k === undefined ? "derived-undef" : "derived-" + k;
  }
}

function localWiden(n: number): string {
  let y: number | undefined = n;
  if (n > 5) y = n * 2;
  if (y === undefined) return "never";
  return "y" + y;
}

function main(): void {
  let acc = "";
  for (let i = 0; i < 5; i++) acc += sub("abcdefgh", i, i + 2) + ",";
  console.log(acc);
  console.log(pick(4), pick(0), pick(-3));
  console.log(loose(2), loose(0));
  console.log(flag(true), flag(false));
  console.log(partial(1), partial());
  console.log(maybe(5), maybe(undefined));
  console.log(orNull(5), orNull(null));
  console.log(dflt(), dflt(null), dflt(2));
  console.log(dfltNum(), dfltNum(5));
  const fs: ((x?: number) => string)[] = [escaped];
  for (const f of fs) console.log(f(1), f());
  console.log(escaped(9));
  const objs: Base[] = [new Base(), new Derived()];
  for (const o of objs) console.log(o.get(1), o.get());
  console.log(localWiden(3), localWiden(8));
  let nanSum = 0;
  for (let i = 0; i < 3; i++) nanSum += pick(NaN) === pick(NaN) ? 1 : 0;
  console.log("nan", nanSum, pick(0) === 0);
}

main();
