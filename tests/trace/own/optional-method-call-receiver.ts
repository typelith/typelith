// `a?.m?.(…)` keeps `a` as the receiver (an optional method of an interface implemented by a class whose method uses
// `this`): the inner `a?.m` is part of the same chain, not a function value called without `this`.
class Seg {
  readonly n: number;
  constructor(n: number) {
    this.n = n;
  }
  declParamsOf(i: number): readonly number[] | undefined {
    return i === 0 ? [this.n, this.n + 1] : undefined;
  }
  getBind(b: number): number {
    return b + this.n;
  }
}
interface PS {
  declParamsOf?(i: number): readonly number[] | undefined;
  getBind(b: number): number;
}
const plain: PS = { getBind: (b: number): number => b };
const segs: ReadonlyMap<string, PS> | undefined = new Map<string, PS>([["a", new Seg(5)], ["p", plain]]);
function info(k: string, i: number): string {
  const binds = segs?.get(k)?.declParamsOf?.(i);
  return binds === undefined ? "none" : binds.join(",");
}
console.log(info("a", 0), info("a", 1), info("p", 0), info("zz", 0));
function pick(n: number): Seg | undefined {
  return n > 0 ? new Seg(n) : undefined;
}
console.log(pick(7)?.getBind?.(1), pick(7)?.declParamsOf(0)?.length);
console.log(pick(0)?.getBind?.(1));
