// JSON.stringify as a value: passed, stored and called there, with the type of its last overload.
function each(list: readonly unknown[], show: (v: unknown) => string): string { return list.map((v) => show(v)).join(" "); }
console.log(each([1, "a", { b: [true, null] }], JSON.stringify));
const show = JSON.stringify;
console.log(show({ a: 1 }), show([1, 2], null, 2).length, show("x"));
const table: Record<string, (v: unknown) => string> = { json: JSON.stringify, text: String };
console.log(table["json"]!("q"), table["text"]!("q"));
console.log(typeof JSON.stringify, JSON.stringify === show, JSON.stringify.name);
// The types of calls are as before: undefined for what has no JSON text, a string for the rest.
const none: undefined = JSON.stringify(undefined), fn: undefined = JSON.stringify(() => 1);
const text: string = JSON.stringify({ n: 1 }), maybe: string | undefined = JSON.stringify([1].find((n) => n > 1));
console.log(none, fn, text, maybe);
