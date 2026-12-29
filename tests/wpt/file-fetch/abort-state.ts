// Exercise the state transitions independently of the EventTarget surface.
const primary = new AbortController();
const secondary = new AbortController();
const signal = AbortSignal.any([primary.signal, secondary.signal, primary.signal]);
console.log(signal.aborted, AbortSignal.any([]).aborted);
secondary.abort("second");
primary.abort("first");
console.log(signal.aborted, signal.reason, AbortSignal.any([primary.signal, secondary.signal]).reason);
const timer = AbortSignal.timeout(0);
console.log(timer.aborted);
timer.onabort = () => console.log(timer.aborted, (timer.reason as DOMException).name);
setTimeout(() => console.log("done"), 30);
