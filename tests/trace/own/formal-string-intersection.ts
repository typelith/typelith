type SizedString = string & { readonly length: number };
const source: unknown = "hello";
const s = source as SizedString;
console.log(s, s.length, s === "hello", s + "!");
const identity = () => 7;
const cast = identity as unknown as () => number;
console.log(identity === cast, cast());
