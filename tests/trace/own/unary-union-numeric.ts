// unary - / ~ on unions of primitives (string | number, boolean | string): ToNumeric gives the same result as ToNumber, convert first and then operate.
function neg(u: string | number): number { return -u; }
function inv(b: boolean | string): number { return ~b; }
function mix(x: number | string | boolean): string { return `${-x} ${~x} ${+x}`; }
console.log(neg("3"), neg(2), neg(""), Object.is(neg(""), -0), neg("0x10"), neg("x"), neg(" 7 "));
console.log(inv(true), inv(false), inv("5"), inv("z"), inv(""));
console.log(mix(1.5), mix("8"), mix(true), mix("q"));
const maybe: string | number = [1, "2"][1]!;
console.log(-maybe * 2, ~maybe);
