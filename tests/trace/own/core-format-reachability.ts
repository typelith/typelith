for (const x of [0, -0, NaN, Infinity, -Infinity, 1e21, 1e20, 1e-6, 1e-7, 5e-324, 1.7976931348623157e308, 0.30000000000000004]) {
  console.log(String(x));
}
for (const x of [new Error('message'), new TypeError('type'), new RangeError('range'), {}, { toString() { return 'custom'; } }]) {
  console.log(String(x));
}
try { console.log(String({ toString: 1 })); } catch (e) { console.log(e instanceof TypeError); }
