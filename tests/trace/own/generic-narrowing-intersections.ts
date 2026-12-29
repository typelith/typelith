// Narrowings in generic bodies that the checker writes as intersections with the type parameter
// `x === null` / `x === undefined` on an `x: T` (T & null, T & undefined), `x!` and `a ?? b` (NonNullable<T> =
// T & {}), and `Array.isArray` on a union with a type parameter (readonly T[] & unknown[]).
function describe<N>(n: N): string {
  if (n === null) {
    const z: N = n;
    return "null:" + String(z);
  }
  if (n === undefined) return "undefined:" + String(n);
  return "value:" + String(n);
}
console.log(describe<number | null>(null), describe<string | undefined>(undefined), describe<number>(3), describe<string>("s"));

function req<T>(x: T | undefined): T {
  return x!;
}
console.log(req<number>(4), req<string>("r"));

function pick<T>(a: T | null | undefined, b: T): T {
  return a ?? b;
}
console.log(pick<number>(null, 1), pick<number>(undefined, 2), pick<number>(0, 3), pick<string>("a", "b"));

function firstDefined<T>(xs: readonly (T | undefined)[], fallback: T): T {
  for (const x of xs) {
    if (x !== undefined) return x;
  }
  return fallback;
}
console.log(firstDefined<number>([undefined, 7, 8], 0), firstDefined<string>([undefined], "none"));

class Box<E> {
  item: E | null = null;
  put(e: E): void {
    this.item = e;
  }
  take(): E {
    const it = this.item;
    if (it === null) throw new Error("empty");
    this.item = null;
    return it;
  }
}
const b = new Box<string>();
b.put("x");
console.log(b.take());
try {
  b.take();
} catch (e) {
  console.log((e as Error).message);
}

function count<T>(v: T | readonly T[]): number {
  return Array.isArray(v) ? v.length : 1;
}
console.log(count<number>([1, 2, 3]), count<number>(5), count<string>(["a"]));
