import assert from "node:assert/strict";
import { test } from "node:test";
import { nativeKeyOp, openReflectionAccess, OPEN_ALL, OPEN_STATICS } from "../src/fe/assemble/open-keys.ts";
import { compileSource } from "./support/front-end.mjs";

test("dynamic Get and Set open both sides of a class, presence and enumeration run no member", () => {
  for (const [name, kind] of [["reflectGet", "Get"], ["reflectSet", "Set"], ["reflectHas", "Has"], ["objectOwnKind", "HasOwn"]]) {
    assert.equal(openReflectionAccess(name), kind);
    assert.equal(nativeKeyOp(name), kind === "Get" || kind === "Set" ? OPEN_ALL : 0);
  }
  assert.equal(openReflectionAccess("objectOwnKeys"), undefined);
  assert.equal(nativeKeyOp("objectOwnKeys"), 0);
  assert.equal(nativeKeyOp("objectGetOwn"), OPEN_STATICS);
});

test("a structural receiver keeps both implementations for Get, neither body for Has", async () => {
  const classes = `class A { get item() { return 1; } }
    class B { get item() { return 2; } }
    export const a = new A(), b = new B();`;
  for (const call of ["get<unknown>", "has"]) {
    const { program } = await compileSource(classes + `
      export function query(o: { readonly item: number }, k: string) {
        return Reflect.${call}(o, k);
      }`, { stdClosure: true });
    for (const owner of ["A", "B"]) {
      const body = [...program.reachableDefs].some(d => d.startsWith(`demo:main.ts#${owner}.`) && d.endsWith("item"));
      assert.equal(body, call === "get<unknown>", owner + " " + call);
    }
  }
});

test("default keys retain both getter bodies without direct property or decorator roots", async () => {
  const { program } = await compileSource(`
    class O { get a(){ return 1 } get b(){ return 2 } }
    function pick(o: object, k: string, _=(k="b")) { return Reflect.get(o,k) as unknown }
    const o = new O();
    console.log(pick(o,"a"), pick(o,"a","given"));
  `, { stdClosure: true });
  for (const key of ["a", "b"]) {
    assert.ok([...program.reachableDefs].some(d => d.startsWith("demo:main.ts#O.") && d.endsWith(key)), key);
  }
});
