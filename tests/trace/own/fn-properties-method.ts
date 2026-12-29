const arrow = () => 1;
arrow.label = "arrow";
function declared(): number { return 2; }
declared.label = "declared";

const holder = { method(): number { return 3; } };
const method = holder.method as (() => number) & { label: string };
method.label = "method";
for (const fn of [arrow, declared, method]) {
  console.log(fn(), fn.label, Object.keys(fn).join(","), Object.hasOwn(fn, "label"));
}
console.log(holder.method === method, JSON.stringify({ method }));
const serializable = () => 4;
serializable.toJSON = (key: string): string => key + ":function";
console.log(JSON.stringify({ serializable }));
