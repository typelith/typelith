// Small regression programs that used to pay for one compile and link each: one dev binary and one release binary,
// a process per case (support/case-binary.mjs). The class and variable declarations under test stay at module level.
import assert from "node:assert/strict";
import { test } from "node:test";
import { caseBinary } from "./support/case-binary.mjs";

const capturedIndex = `
  function increment() {
    let values: number[] | undefined
    return (index: number) => {
      if (!values) values = [2, 3]
      values[index] = values[index]! + 1
      return values[index]
    }
  }
  const next = increment()
  export function run() { console.log(next(1), next(0), next(1)) }
`;

const restTuple = `
  interface Five { send(a: string, b: string, c: string, d: readonly string[], e?: boolean): void }
  type Fn = (a: string, b: string, c: string, d: readonly string[], e?: boolean) => void
  class Base { send(a: string, b: string, c: string, d: readonly string[]): void {} }
  class Rest extends Base implements Five {
    override send(...args: Parameters<Base["send"]>): void { console.log(args.length) }
  }
  class Tuple implements Five {
    send(...args: [string, string, string, readonly string[]]): void { console.log(args.length) }
  }
  const restFn: Fn = (...args: [string, string, string, readonly string[]]): void => { console.log(args.length) }
  const all: Five[] = [new Rest(), new Tuple()]

  type Pair = (a: number, b: number, c?: unknown) => number
  const count: Pair = (...xs: [number, number]) => xs.length
  const sum: Pair = (...xs: [number, number]) => {
    const values: readonly unknown[] = xs
    console.log(values[2])
    return xs[0] + xs[1]
  }
  function direct(a: number, b: number, c?: unknown): number
  function direct(...xs: [number, number]): number { return xs.length }
  export function run() {
    for (const x of all) x.send("a", "b", "c", ["d"], true)
    restFn("a", "b", "c", ["d"], true)
    console.log(count(10, 20, true))
    console.log(sum(10, 20, "extra"))
    console.log(count(10, 20), direct(10, 20, true))
  }
`;
const restTupleOutput = "5\n5\n5\n3\nextra\n30\n2 3\n";

const dev = caseBinary({
  "captured-index": capturedIndex,
  "rest-tuple": restTuple,
  "constructor-result": `
    class Item {
      static empty = new Item(0)
      n: number
      constructor(n: number) {
        this.n = n
        if (!n && Item.empty) return Item.empty
        if (n === 1) return
      }
    }
    class Derived extends Item {
      constructor(n: number) { super(n); this.n += 10 }
    }
    export function run() {
      console.log(new Item(0) === Item.empty, new Item(1).n, new Item(2).n)
      console.log(new Derived(0) === Item.empty, Item.empty.n, new Derived(5).n)
    }
  `,
  "default-expression": {
    "words.ts": 'export default ["甲", "乙"]',
    "text.ts": 'export default "中文"',
    "snapshot.ts": "let x = 3; export default x; x = 9; export function current() { return x }",
    "effect.ts": "let n = 0; export default ++n; n++; export function count() { return n }",
    "main.ts": `
      import words from "./words.js"
      import text from "./text.js"
      import snapshot, {current} from "./snapshot.js"
      import first, {count} from "./effect.js"
      export function run() { console.log(words.join(""), text, snapshot, current(), first, count()) }
    `,
  },
  "default-function": {
    "lib.ts": "function inc(n: number) { return n + 1 } export default inc",
    "index.ts": 'import inc from "./lib.js"; export {inc}',
    "main.ts": `
      import {inc} from "./index.js"
      const f = inc
      export function run() { console.log(f(8), inc(5)) }
    `,
  },
  "imported-factory": {
    "classes.ts": `
      class Base { constructor(readonly x: number, readonly y: number, readonly z = 0) {} }
      export class Child extends Base {
        constructor(a: number, b = a) { super(a, b) }
        static make(a: number) { return new this(a) }
      }
      export class Inherited extends Base {}
    `,
    "index.ts": 'export {Child, Inherited} from "./classes.js"',
    "main.ts": `
      import {Child, Inherited} from "./index.js"
      function make(C: typeof Inherited) { return new C(2, 3, 5) }
      export function run() { console.log(Child.make(4).y, make(Inherited).z) }
    `,
  },
  "default-snapshot": {
    "classes.ts": `
      class Box { static empty = new Box(0); constructor(readonly value: number) {} }
      export default Box
    `,
    "main.ts": `
      import B from "./classes.js"
      export function run() { console.log(B.empty.value, new B(7).value, B.empty instanceof B) }
    `,
  },
  "logical-join": `
    class Box { flag = true; count = 7 }
    function test(box: Box) { return box && box.flag }
    function count(box: Box) { return box && box.count }
    function nullable(box: Box | null) { return box && box.flag }
    const b = new Box()
    export function run() { console.log(test(b), count(b), nullable(null), nullable(b)) }
  `,
  "logical-captured": `
    function call(fn: () => void) { fn() }
    function raised(other: boolean) {
      let x = false
      call(() => { x = true })
      return [x || other, x && other, !x || other, !x && other].join()
    }
    function lowered(other: boolean) {
      let x = true
      call(() => { x = false })
      return [x || other, x && other, !x || other, !x && other].join()
    }
    function filled(other: string) {
      let x: string | null = null
      call(() => { x = "set" })
      return x ?? other
    }
    function emptied(other: string) {
      let x: string | null = "set"
      call(() => { x = null })
      return x ?? other
    }
    function narrowed(x: string | null, other: string): string {
      call(() => { x = x })
      return x !== null ? x && other : "none"
    }
    export function run() {
    console.log(raised(false), raised(true))
    console.log(lowered(false), lowered(true))
    console.log(filled("other"), emptied("other"), narrowed("a", "b"), narrowed(null, "b"))
    }
  `,
  "logical-negated": `
    class Box { flag = true }
    function flip(b: Box) { b.flag = !b.flag }
    function test(b: Box, other: boolean) {
      b.flag = true
      flip(b)
      console.log(!b.flag || other, !!b.flag && other, !b.flag && "taken")
      b.flag = false
      flip(b)
      console.log(!b.flag && other, !!b.flag || other, !b.flag || "taken")
    }
    export function run() {
      test(new Box(), false)
      test(new Box(), true)
    }
  `,
  "namespace-generic": {
    "lib.ts": "export function id<T>(x: T): T { return x }",
    "main.ts": `
      import * as lib from "./lib.js"
      const obj = {lib}
      export function run() { console.log(obj.lib.id(7), obj.lib.id("漢"), obj.lib === lib) }
    `,
  },
  "namespace-generic-object": {
    "lib.ts": "function id<T>(x: T): T { return x } export const api = { id }",
    "main.ts": `
      import * as lib from "./lib.js"
      const obj = { lib }
      export function run() { console.log(obj.lib.api.id(7)) }
    `,
  },
  "namespace-base-class": {
    "base.ts": "export class Base { readonly n: number; constructor(n: number) { this.n = n } twice(): number { return this.n * 2 } }",
    "lib.ts": 'import * as base from "./base.js"\nexport { base }',
    "front.ts": 'export { Base as Front } from "./base.js"',
    "main.ts": `
      import { base } from "./lib.js"
      import * as direct from "./base.js"
      import * as front from "./front.js"
      class A extends base.Base { constructor(n: number) { super(n + 1) } }
      class B extends direct.Base { m = 1; constructor() { super(5); this.m = super.twice() } }
      class C extends front.Front { override twice(): number { return super.twice() + 1 } }
      export function run() { console.log(new A(1).twice(), new B().m, new A(1) instanceof direct.Base, new C(3).twice(), new C(3) instanceof direct.Base) }
    `,
  },
  "reflect-constructor-target": `
    let calls = 0
    function target(x: unknown) { calls++; return x }
    function probe(x: unknown) {
      try { console.log(Reflect.get<unknown>(target(x), "constructor")) }
      catch (e) { console.log(e instanceof TypeError) }
    }
    export function run() {
      probe(1)
      probe({ constructor: 7 })
      console.log(calls)
    }
  `,
  "private-static-owner": `
    class C {
      "#x" = 1
      static #x = 2
      static has(o: object) { return #x in o }
    }
    export function run() { console.log(C.has(C), C.has(new C())) }
  `,
  "private-field-method": `
    class C {
      #x = () => 7
      static "#x"() { return 0 }
      read() { return this.#x }
    }
    export function run() {
      const f = new C().read()
      console.log(f())
    }
  `,
  "private-brand-path": `
    function init() { return 2 }
    class C {
      "@brand#x" = 1
      static #x = init()
      static read() { return C.#x }
    }
    export function run() { console.log(C.read(), new C()["@brand#x"]) }
  `,
  "private-nullable": `
    class Link { observed: Signal | null = null; }
    class Signal extends EventTarget {
      #link: Link | null = null;
      observe(): void {
        const link = this.#link;
        if (link !== null) link.observed = this;
      }
    }
    export function run() {
      new Signal().observe();
      console.log(1);
    }
  `,
});

const release = caseBinary({
  "captured-index": capturedIndex,
  "rest-tuple": restTuple,
  "inline-constructor-self": {
    "base.ts": `
      export class Base { constructor(readonly id: number) {} }
      export class Replace {
        static shared = new Replace(false)
        constructor(reuse: boolean) {
          if (reuse) return Replace.shared
        }
      }
    `,
    "main.ts": `
      import {Base, Replace} from "./base.js"
      class Child extends Base {
        #value: number
        constructor(n: number) { super(n); this.#value = n + 1 }
        read() { return this.#value }
      }
      class Derived extends Replace { constructor(reuse: boolean) { super(reuse) } }
      export function run() {
        console.log(new Child(6).read(), new Derived(true) === Replace.shared, new Derived(false) === Replace.shared)
        console.log(Array.from(new Uint8Array([1, 2, 3])).join(","))
      }
    `,
  },
}, { args: ["--release"] });

// Its writes through an unknown key reach every property of the program, so it does not share a closed world.
const openWrites = caseBinary({
  "constructor-alias": {
    "row.ts": `
      export class Row {
        static calls = 0
        readonly fixed = 7
        constructor(public value: number) { Row.calls++ }
      }
      export class Cached {
        static empty = new Cached(0)
        constructor(public value: number) {
          if (value === 0 && Cached.empty) return Cached.empty
        }
      }
    `,
    "main.ts": `
      import { Row, Cached } from "./row.js"
      const row = new Row(1)
      const data = row as unknown as Record<string, unknown>
      function write(key: string, value: unknown) {
        try { data[key] = value; console.log(data[key]) }
        catch (e) { console.log(e instanceof TypeError) }
      }
      export function run() {
        write("value", 42)
        write("value", "bad")
        write("fixed", 0)
        console.log(Row.calls, row.value, row.fixed)
        console.log(new Cached(0) === Cached.empty, new Cached(2).value)
      }
    `,
  },
}, { args: ["--release"] });

const cases = [
  [dev, "captured-index", "a lazy array captured by a callback retains checked indexing on reads and writes (dev)"],
  [release, "captured-index", "a lazy array captured by a callback retains checked indexing on reads and writes (release)"],
  [dev, "rest-tuple", "fixed rest tuples keep extra arguments through dispatch, closures and direct calls (dev)", restTupleOutput],
  [release, "rest-tuple", "fixed rest tuples keep extra arguments through dispatch, closures and direct calls (release)", restTupleOutput],
  [dev, "constructor-result", "new and super use an explicit constructor result or the initialized receiver"],
  [dev, "default-expression", "evaluates default expressions once in source order, including a mutable identifier snapshot", "甲乙 中文 3 9 1 2\n"],
  [dev, "default-function", "a named re-export of a default function identifier links its closure thunk", "9 6\n"],
  [dev, "imported-factory", "an imported subclass factory uses its own constructor through a barrel", "4 5\n"],
  [dev, "default-snapshot", "export default C after a class declaration keeps its static and instance identity", "0 7 true\n"],
  [dev, "logical-join", "a truthy class operand can guard a boolean or number expression", "true 7 null true\n"],
  [dev, "logical-negated", "negating a mutable field must not fold either short-circuit edge",
    "true false taken\nfalse true taken\ntrue false taken\nfalse true taken\n"],
  [dev, "logical-captured", "a local that a callback assigned must not fold either short-circuit edge"],
  [dev, "namespace-generic", "a namespace used as a value can contain a generic function", "7 漢 true\n"],
  [dev, "namespace-generic-object", "namespace getters can return objects with generic members", "7\n"],
  [dev, "namespace-base-class", "a class of a namespace is a base whose constructor is called", "4 10 true 7 true\n"],
  [dev, "reflect-constructor-target", "Reflect.get checks a constructor receiver and evaluates it once", "true\n7\n2\n"],
  [dev, "private-static-owner", "a public instance field cannot hide a static private brand", "true false\n"],
  [dev, "private-field-method", "a private field read ignores a public static method with the same spelling", "7\n"],
  [dev, "private-brand-path", "a static private initialization flag cannot collide with a public field", "2 1\n"],
  [dev, "private-nullable", "dev preserves nullable private links on derived event targets", "1\n"],
  [release, "inline-constructor-self", "inlined super preserves derived field slots and explicit replacement identities", "7 true false\n1,2,3\n"],
  [openWrites, "constructor-alias", "release retains imported constructor effects, replacements and checked instance writes", "42\ntrue\ntrue\n1 42 7\ntrue 2\n"],
];
for (const [binary, name, title, expected] of cases) {
  test(title, () => assert.equal(binary.run(name), expected ?? binary.node(name)));
}
