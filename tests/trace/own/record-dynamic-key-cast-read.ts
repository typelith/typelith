function lie(): "a" | "b" { return "missing" as "a" | "b"; }
const r: Record<"a" | "b", number | undefined> = { a: 1, b: 2 };
console.log("before read");
console.log(r[lie()]);
