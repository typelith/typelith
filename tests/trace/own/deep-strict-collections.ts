import { isDeepStrictEqual as eq } from "lith:cli";
import { deepStrictEqual } from "lith:test";
function pair(a: unknown, b: unknown): void {
  let accepted = false;
  try { deepStrictEqual(a, b); accepted = true; } catch {}
  console.log(eq(a, b), eq(b, a), accepted);
}
pair(new Set([1, 2]), new Set([2, 1])); pair(new Set([1]), new Set([2]));
pair(new Set([{ x: 1 }, { x: 1 }]), new Set([{ x: 1 }, { x: 2 }]));
pair(new Set([{ x: 1 }, { x: 2 }]), new Set([{ x: 2 }, { x: 1 }]));
const a = new Map<unknown, unknown>(), b = new Map<unknown, unknown>();
pair(a, b); a.set("self", a); pair(a, b); b.set("self", b); pair(a, b);
a.set({ x: 1 }, [1]); a.set({ x: 1 }, [2]);
b.set({ x: 1 }, [2]); b.set({ x: 1 }, [1]); pair(a, b);
a.set("extra", 1); b.set("extra", 2); pair(a, b);
const x = new Set<unknown>(), y = new Set<unknown>();
x.add(x); y.add(y); pair(x, y);
x.add(new Date(1)); y.add(new Date(2)); pair(x, y);
const e = new Error("cycle"), f = new Error("cycle");
e.cause = e; f.cause = f; pair(e, f);
pair(new Map([["a", 1]]), new Map([["b", 1]]));
