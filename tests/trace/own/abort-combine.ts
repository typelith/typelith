const first = new AbortController();
const second = new AbortController();
const signals = [first.signal, second.signal, first.signal];
const joined = AbortSignal.any(signals);
signals.length = 0;
console.log(joined.aborted, AbortSignal.any([]).aborted);
let calls = 0;
joined.onabort = () => { calls++; };
second.abort("second");
first.abort("first");
console.log(joined.aborted, joined.reason, calls);
console.log(AbortSignal.any([first.signal, second.signal]).reason);
try { AbortSignal.timeout(-1); } catch (e) { console.log(e instanceof RangeError); }
const timed = AbortSignal.timeout(0);
console.log(timed.aborted);
const keepAlive = setTimeout(() => console.log("timeout did not fire"), 1000);
timed.onabort = () => {
  clearTimeout(keepAlive);
  const reason = timed.reason as DOMException;
  console.log(timed.aborted, reason.name, reason.message, reason.code);
};
