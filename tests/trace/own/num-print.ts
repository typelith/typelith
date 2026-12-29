// Number-to-string conversion (shortest round-trip, exponent thresholds).
console.log(1, 1.0, 1.5, -2.25, 100, 1234567890);
console.log(0.1, 0.2, 0.3, 1 / 3, 2 / 3, 10 / 3);
console.log(123.456, 1e21, 1e20, 123456789012345680000, 1.5e21);
console.log(1e-6, 1e-7, 0.000001, 0.0000001, 1.23e-10);
console.log(5e-324, 1.7976931348623157e308, 2 ** 53, 2 ** 64);
console.log(0.000123, 123e-20, 1e100, -1e-100);
console.log(4.35, 0.5, 2.675, 1.005, 100.01);
console.log(String(1e21), String(0.1), `${1.25}`, `${1e-7}`);
const vals = [1 / 7, Math.PI, Math.E, Math.sqrt(2), 0.1 * 3, 1.1 * 1.1];
for (const v of vals) console.log(v);
let acc = 0;
for (let i = 0; i < 10; i++) acc += 0.1;
console.log(acc, acc * 1e15, acc / 1e15);
