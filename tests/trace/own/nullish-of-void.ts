// A variable of type void holds what the function returned: `??` looks at the value.
let k = 0;
const next: () => void = () => ++k;
const nothing: () => void = () => {};
const none: () => void = () => null;
const w = next();
const x = w ?? next();
console.log(k, x, w == null, typeof w);
console.log(nothing() ?? "right", none() ?? "right", k);
function pick(f: () => void): unknown { return f() ?? "default"; }
console.log(pick(next), pick(nothing), pick(() => "text"), pick(() => 0), pick(() => ({ a: 1 })));
const maybe: void | number = k > 100 ? undefined : k;
console.log(maybe ?? -1);
