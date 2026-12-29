function write(output: Console): void { output.log("ok"); }
function hasKey(reflection: Reflect): boolean { return reflection.has({ a: 1 }, "a"); }
function clockValue(clock: Performance): boolean { return clock.now() >= 0; }
function hasCrypto(value: Crypto): string { return typeof value.subtle; }

write(console);
console.log(hasKey(Reflect), clockValue(performance), hasCrypto(crypto));
