// String(x) and Number(s) conversions.
console.log(String(0), String(-0), String(1.5), String(1e21), String(-1e-7), String(123456789));
console.log(String(true), String(false), String(undefined), String(null), String("s"));
console.log(Number("42"), Number("-3.5"), Number("  12  "), Number(""), Number("1,000"), Number("Infinity"));
console.log(Number("0b101"), Number("0o17"), Number(".5"), Number("5."), Number("+-1"));
const n = 255;
console.log(n.toString(), n.toString(16), `${n}` === String(n));
console.log(String(0.1 + 0.2) === "0.30000000000000004");
