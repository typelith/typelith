// @deviation: #2 — Own static accessors are fixed and cannot be deleted.
import { reflect } from "lith:reflect";
let calls = 0;
class Base {
  @reflect get visible(): number { return ++calls; }
  get hidden(): number { return ++calls; }
  @reflect static get visible(): number { return ++calls; }
  static get hidden(): number { return ++calls; }
}
class Child extends Base {}
function probe(target: object, k: string): void {
  const o = target as Record<string, unknown>;
  console.log(k in o, Reflect.has(o, k), Object.hasOwn(o, k));
  try { console.log(delete o[k]); } catch (e) { console.log((e as Error).name); }
}
function run(k: string): void {
  probe(new Child(), k);
  probe(Base, k);
  probe(Child, k);
}
run("visible");
run("hidden");
console.log(calls);
