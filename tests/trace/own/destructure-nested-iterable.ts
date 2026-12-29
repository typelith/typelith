// The source of a nested destructuring is the literal `[s]` with s a union of class-instance Iterable / generator / Map / Set / string / array and Iterable:
// the literal's contextual type comes from the pattern (`[[a]]` infers `[number[]]`) and is only a shape hint; elements must not be converted to arrays by it (this was an invalid cast).
class Two implements Iterable<number> {
  [Symbol.iterator](): Iterator<number> {
    let i = 0;
    return { next: (): IteratorResult<number> => i < 2 ? { value: ++i + 10, done: false } : { value: undefined, done: true } };
  }
}
function* gen(): Generator<number> { yield 21; yield 22; }

function declLiteral(): void {
  const s = new Two();
  const [[a]] = [s];
  const [[b = 1]] = [s];
  const [[c], [d]] = [s, gen()];
  const [[e = 5]] = ["xy"];
  const [[f, g]] = [new Map<string, number>([["k", 7]])];
  const [[h]] = [new Set<number>([4, 5])];
  const [[[i]]] = [[s]];
  const [[j], ...rest] = [s, gen(), s];
  const [[...k]] = [s];
  console.log(a, b, c, d, e, f, g, h, i, j, rest.length, k.length);
}

function declUnion(): void {
  const s = new Two();
  const u: number[] | Two = Math.random() > 2 ? [1] : s;
  const [a = 9] = u;
  const us: (number[] | Two)[] = [[1], s];
  const [x, y] = us;
  const [p = 9] = x as number[] | Two;
  const [q = 9] = y as number[] | Two;
  console.log(a, p, q);
}

function assignLiteral(): void {
  const s = new Two();
  let a: number | undefined;
  let b: number | undefined;
  [[a]] = [s];
  [[b = 3]] = [gen()];
  console.log(a, b);
  [[a]] = [[8]];
  console.log(a);
  let c: number | undefined;
  let d: number | undefined;
  ({ q: [c], r: [d = 2] } = { q: s, r: gen() });
  console.log(c, d);
}

function forHeads(): void {
  const s = new Two();
  const rows: [Two][] = [[s]];
  const rowsGen: [Generator<number>][] = [[gen()]];
  const rowsStr: [string][] = [["xy"]];
  for (const [[a]] of rows) console.log(a);
  for (const [[a = 1]] of rowsGen) console.log(a);
  for (const [a] of [s, s]) console.log(a);
  let b: number | undefined;
  for ([[b]] of rows) console.log(b);
  for (const [[a = 1]] of rowsStr) console.log(a);
  for (const [k, [v]] of new Map<string, [number, number]>([["m", [3, 4]]])) console.log(k, v);
}

function paramFirst([[a = 1]]: [Two]): void { console.log(a); }
function paramDefault([[a]] = [new Two()]): void { console.log(a); }
function paramIter([a = 1]: Iterable<number>): void { console.log(a); }
function paramNested([[a]]: [Iterable<number>]): void { console.log(a); }
function paramUnion([a]: number[] | Iterable<number>): void { console.log(a); }

function nestedDefault(): void {
  const s = new Two();
  const none: [Two?] = [];
  const [[x] = s] = none;
  const holes: [Two | undefined] = [undefined];
  const [[y] = s] = holes;
  const [{ length: n }] = ["xy"];
  console.log(x, y, n);
}

const cases: [string, () => void][] = [
  ["declLiteral", declLiteral],
  ["declUnion", declUnion],
  ["assignLiteral", assignLiteral],
  ["forHeads", forHeads],
  ["paramFirst", () => paramFirst([new Two()])],
  ["paramDefault", () => paramDefault()],
  ["paramIter", () => paramIter(new Two())],
  ["paramNested", () => paramNested([gen()])],
  ["paramUnion", () => { paramUnion([3]); paramUnion(new Two()); }],
  ["nestedDefault", nestedDefault],
];

function main(): void {
  for (const [name, f] of cases) {
    try {
      f();
    } catch (e) {
      console.log(name, "threw");
    }
  }
}
main();
