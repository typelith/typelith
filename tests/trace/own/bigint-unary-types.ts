// Unary `-` / `~` / `+` fold by operand type whether ToNumber is needed: bigint literal unions and constrained type parameters stay bigint,
// likewise on the number side; `number | bigint` dispatches on the run-time value.
function show(tag: string, f: () => unknown): void {
  try {
    const v = f();
    console.log(tag, typeof v, String(v));
  } catch (e) {
    console.log(tag, (e as Error).name, (e as Error).message);
  }
}

const negUnion = (x: 1n | 2n) => -x;
const notUnion = (x: 1n | 2n) => ~x;
// the checker types `-x` (x: T extends bigint) as number, so only the value is observed here, not through a return position declared number
function negParam<T extends bigint>(x: T): string { return String(-x); }
function notParam<T extends bigint>(x: T): string { return String(~x); }
function negLits<T extends 3n | 4n, U extends T>(x: U): string { return String(-x); }
show("neg union", () => negUnion(1n));
show("not union", () => notUnion(2n));
show("neg param", () => negParam(5n));
show("not param", () => notParam(6n));
show("neg nested param", () => negLits(4n));
show("neg big", () => negParam(2n ** 70n));

const numNeg = (x: 1 | 2) => -x;
const numNot = (x: 1 | 2) => ~x;
const numPos = (x: 0 | 2) => +x;
const numZero = (x: 0 | 2) => -x;
function numParam<T extends number>(x: T) { return [-x, ~x, +x].join(); }
show("number union", () => [numNeg(1), numNot(2), numPos(0)].join());
show("number param", () => numParam(7.5));
show("negative zero", () => Object.is(numZero(0), -0));

const mixed = (x: number | bigint) => -x;
function mixedParam<T extends number | bigint>(x: T): string { return String(-x); }
function mixedNot<T extends number | bigint>(x: T): string { return String(~x); }
show("mixed", () => [mixed(1), mixed(2n)].join());
show("mixed param number", () => mixedParam(1.5));
show("mixed param bigint", () => mixedParam(9n));
show("mixed param not", () => [mixedNot(3), mixedNot(4n)].join());

// other types still go through ToNumber
const strs = (x: "1" | "0x10") => +x;
const loose = (x: 1 | "2") => -x;
show("string union", () => [strs("1"), strs("0x10")].join());
show("number or string", () => [loose(1), loose("2")].join());
show("boolean", () => -(true as boolean));
