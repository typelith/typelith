// Every signal made with AbortSignal.any is marked before the first callback runs; the source's callbacks come first.
const source = new AbortController(), other = new AbortController();
const a = AbortSignal.any([source.signal]), b = AbortSignal.any([source.signal]);
const both = AbortSignal.any([source.signal, other.signal]);
const nested = AbortSignal.any([a, both]);
const log: string[] = [];
source.signal.onabort = () => { log.push("source " + a.aborted + " " + nested.aborted); };
a.onabort = () => { log.push("a " + b.aborted); other.abort("second"); };
b.onabort = () => { log.push("b"); };
both.onabort = () => { log.push("both " + both.reason); };
nested.onabort = () => { log.push("nested " + nested.reason); };
source.abort("first");
source.abort("again");
console.log(log.join("; "), other.signal.reason);
