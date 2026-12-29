let globalIndex = 1;
function prepare(): { a: number[]; alias: unknown[] } {
  const a = [1.25, 2.5]; const i = 1; a[i] = 3.5; return { a, alias: a as unknown[] };
}
const kept = prepare();
function run(input: number, flag: boolean): void {
  const a = [1.25, 2.5, 3.75, 4.5];
  const alias: unknown[] = a as unknown[];
  const i = input & 3;
  const copy = i;
  const wide: unknown = copy;
  const chosen = flag ? copy : 0;
  console.log(input, a[i], alias[copy], a[wide as number], a[chosen]);
  const high = 2147483648;
  const huge = 4294967296;
  const unsigned = input >>> 0;
  const fraction = 0.5;
  const nan = NaN;
  const inf = Infinity;
  const minusZero = -0;
  console.log(a[high], a[huge], a[unsigned], a[fraction], a[nan], a[inf], a[minusZero], 1 / minusZero);
  let mixed = 0;
  const earlier = mixed;
  if (flag) mixed = fraction;
  console.log(a[mixed], a[earlier]);
  let captured = 0;
  const swap = () => { captured = fraction; };
  swap();
  console.log(a[captured], a[globalIndex]);
  for (let counter = 0; counter < 2; counter++) alias[counter] = counter + 0.25;
  let target = 0;
  console.log(a[(target = chosen)] = 7.25, target, a[target], a === alias);
  const constant = 4;
  a[constant] = 8.5;
  console.log(a.length, alias[constant], a.join(","));
}
function defaultIndex(flag: boolean): void {
  const a = [1.25, 2.5];
  let absent: unknown;
  if (flag) absent = 1;
  // Undefined through "as number" is a checked conversion (TypeError); only honest values here
  if (absent === undefined) { console.log(undefined); return; }
  const copied = absent as number;
  console.log(a[copied]);
}
console.log(kept.a[globalIndex], kept.a === kept.alias);
defaultIndex(false); defaultIndex(true);
for (const input of [NaN, Infinity, -0, -1, 2147483648, 4294967296, 0.5, 3]) { run(input, true); run(input, false); }
