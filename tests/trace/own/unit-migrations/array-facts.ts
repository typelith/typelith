let globalArray: number[] = [1.25, 2.5];
function prepare(): { a: number[]; alias: unknown[] } { const a = [3.25, 4.5]; return { a, alias: a as unknown[] }; }
const kept = prepare();
const weak = new WeakMap<number[], string>();
weak.set(kept.a, "kept");
function work(flag: boolean): void {
  const a = [1.25, 2.5, 3.75];
  const alias: unknown[] = a as unknown[];
  alias[1 | 0] = 8.5;
  const ref: (number | undefined)[] = [4.25, 5.5];
  const b = ref as number[];
  const mixed = flag ? a : b;
  let reassigned = a;
  if (flag) reassigned = b;
  let captured = a;
  const swap = () => { captured = b; };
  swap();
  const map = a.map(x => x + 0.5);
  const slice = a.slice(0, 2);
  const holes = new Array<number>(2);
  holes[0] = 6.25;
  let j = 1;
  console.log(a === alias, a[1], a[1 << 1], a[j & 1], a[j ^ 0], a[j >> 0], a[~(-2)]);
  console.log(mixed[0], reassigned[0], captured[0], map[0], slice[1], holes[0], holes[1]);
  console.log(a[-0], a[NaN], a[0.5], a[Infinity], a[-1], a[2147483648], a[4294967296], a[-1 >>> 0]);
  console.log(b[0], b[1], b[0.5], b[5], b[1 | 0]);
  a[3] = 9.5;
  alias.push(10.5);
  a.length = 2;
  a.push(11.5);
  console.log(a.join(","), alias.length, alias[2], a === alias);
  function receiver(): number[] { console.log("receiver"); return a; }
  function index(): number { console.log("index"); return 0; }
  function value(): number { console.log("value"); return 7.5; }
  console.log(receiver()[index() | 0] = value());
  console.log(a[0]);
  globalArray = b;
}
console.log(kept.a === kept.alias, weak.get(kept.alias as number[]));
kept.alias[0] = 7.25;
console.log(kept.a[0]);
work(false);
work(true);
console.log(globalArray[0]);
