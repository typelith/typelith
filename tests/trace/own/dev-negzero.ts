// IEEE-754 signed zero across scalar operations, formatting, and collections.

function show(label: string, x: number): void {
  // every observation that distinguishes -0 from +0 in JS
  console.log(label, x, 1 / x, Object.is(x, 0), Object.is(x, -0), Math.sign(x), 1 / Math.sign(x), Math.atan2(x, -1),
    JSON.stringify(x), String(x), `${x}`, x.toFixed(2), [x], Math.min(x, 0), Math.max(x, 0), 1 / Math.min(x, 0));
}

function neg(a: number): number {
  return -a;
}
function mul(a: number, b: number): number {
  return a * b;
}
function div(a: number, b: number): number {
  return a / b;
}
function mod(a: number, b: number): number {
  return a % b;
}

// constants and constant-shaped expressions
show("lit", -0);
show("neg0", -(0));
show("mul", 0 * -1);
show("div", 0 / -5);
show("mod", -4 % 2);
show("round", Math.round(-0.4));
show("ceil", Math.ceil(-0.5));
show("trunc", Math.trunc(-0.9));
show("fround", Math.fround(-1e-50));
show("underflow", -1e-200 * 1e-200);
show("divinf", -1 / Infinity);
show("pow", Math.pow(-1e-200, 3));
show("parseFloat", parseFloat("-0"));
show("Number", Number("-0"));
show("JSON.parse", JSON.parse("-0") as number);
show("unaryPlus", +"-0.0");
show("atan2", Math.atan2(-1e-320, 1e300));

// the same operations on values whose representation the optimizer chooses (int32 parameters / loop variables and f64 ones)
let ints = "";
let floats = "";
for (let i = -2; i <= 2; i++) {
  const z = i - i; // int32 0
  ints += " " + (1 / neg(z)) + "," + (1 / mul(z, i)) + "," + (1 / mod(i, 1)) + "," + (1 / (z * -3)) + "," + (1 / -z);
  const f = i * 0.5;
  floats += " " + (1 / neg(f - f)) + "," + (1 / mul(f - f, f)) + "," + (1 / div(f - f, f)) + "," + (1 / mod(f, 0.5)) + "," + (1 / Math.round(f / 10));
}
console.log("ints", ints);
console.log("floats", floats);

// -0 used as a key / in collections behaves as +0 (as it already did in JS for Map / Set / includes)
const m = new Map<number, string>();
m.set(-0, "zero");
console.log(m.get(0), [0].includes(-0), [-0].indexOf(0), new Set<number>([0, -0]).size);
