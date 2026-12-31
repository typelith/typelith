// Object.assign onto an error, and what its type does not say
interface Coded extends Error { code: string }
class Mine extends Error { path = ""; }
declare const keys: Record<string, unknown>;
declare const maybe: Error | undefined;
export const made = Object.assign(new Error("m"), { code: "E", name: "N" });
export const typed = Object.assign(new TypeError("m"), { code: "E" }, { status: 1 }) as Error as Coded;
export const mine = Object.assign(new Mine("m"), { path: "/", status: 1 });
console.log(typed.code, mine.path);
// @expect TS2339 TSS1098
console.log(made.code);
// @expect TS2339 TSS1098
console.log(maybe?.code);
// @expect TSS1067
Object.assign(new Error("m"), { toString: () => "x" });
// @expect TSS1067
Object.assign(new Error("m"), { name: 5 });
// @expect TSS1067
Object.assign(new Mine("m"), { path: 5 });
// @expect TSS1067
Object.assign(new Error("m"), keys);
// @expect TSS1067
Object.assign(new Map<string, string>(), { code: "E" });
