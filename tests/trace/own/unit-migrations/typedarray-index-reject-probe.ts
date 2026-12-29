// Checker diagnostics remain visible on these operations.
const buffer = new ArrayBuffer(8);
const u = new Uint8Array(buffer, 1, 4);
let converted = 0;
const raw = { valueOf(): number { converted++; return 255; } };
let log = "";
function receiver(): Uint8Array { log += "b"; return u; }
function key(): number { log += "k"; return 0; }
log = "";
// @ts-expect-error: unchecked read in compound assignment
receiver()[key()] += 3; console.log(log, u[0]);
log = "";
// @ts-ignore: unchecked read is intentional
const old = receiver()[key()]++; console.log(log, old, u[0]);
log = "";
// @ts-ignore: unchecked read is intentional
const next = ++receiver()[key()]; console.log(log, next, u[0]);
// @ts-ignore: standard numeric index signature intentionally rejects string '-0'
u["-0"] = Number(raw);
u["NaN"] = Number(raw); u["Infinity"] = Number(raw); u[-1] = Number(raw); u[1.5] = Number(raw); u[2 ** 53] = Number(raw);
// @ts-ignore: standard numeric index signature intentionally rejects string '-0'
console.log(u["-0"], u["NaN"], u["Infinity"], u[-1], u[1.5], u[2 ** 53], converted, u[0]);
