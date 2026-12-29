// Nothing but AbortSignal.timeout is pending: the program ends now, listened to or not, alone or under AbortSignal.any.
export {};
const late = AbortSignal.timeout(3000);
late.addEventListener("abort", () => console.log("never: listener"));
const any = AbortSignal.any([new AbortController().signal, AbortSignal.timeout(3000)]);
any.onabort = () => console.log("never: any");
const nested = AbortSignal.any([any, late]);
nested.addEventListener("abort", () => console.log("never: nested"));
console.log(late.aborted, any.aborted, nested.aborted);
// a cleared timer does not count, and the last one that fires lets the program end
clearTimeout(setTimeout(() => console.log("never: cleared"), 3000));
setTimeout(() => { AbortSignal.timeout(3000).onabort = () => console.log("never: from a timer"); console.log("last"); }, 10);
