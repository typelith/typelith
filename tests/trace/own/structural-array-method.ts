function show(x: { toString(): string }): string { return x.toString(); }
interface Joinable { join(separator: string): string }
function joined(x: Joinable): string { return x.join("/"); }
console.log(show([1, 2]), show({ toString: () => "object" }));
console.log(joined(["a", "b"]), joined({ join: s => s + "custom" }));
function append(x: { push(...xs: number[]): number }, xs: number[]): number { return x.push(...xs); }
const values = [1];
console.log(append(values, [2, 3]), values);
function tryFind(x: { findIndex(cb: unknown): unknown }): void {
  try { console.log(x.findIndex(0)); } catch (e) { console.log(e instanceof TypeError); }
}
tryFind([]);
tryFind({ findIndex: cb => cb });
