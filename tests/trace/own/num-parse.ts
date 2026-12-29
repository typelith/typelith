// parseInt / parseFloat / Number(string).
console.log(parseInt("42"), parseInt("  -17xyz"), parseInt("0x1f"), parseInt("ff", 16), parseInt("101", 2));
console.log(parseInt(""), parseInt("abc"), parseInt("12.9"), parseInt("-0"), parseInt("z", 36));
console.log(parseInt("123", 0), parseInt("077"), parseInt("10", 37), parseInt("+5"));
console.log(parseFloat("3.14abc"), parseFloat("  .5"), parseFloat("-1e3"), parseFloat("Infinityx"));
console.log(parseFloat("1e-7"), parseFloat("abc"), parseFloat("0x10"), parseFloat("-.25e+2"));
console.log(Number("12"), Number(""), Number("  7  "), Number("1e3"), Number("0x10"), Number("12px"));
console.log(Number.parseInt("99", 10), Number.parseFloat("2.5"));
console.log(Number(true), Number(false), Number(null), Number(undefined));
