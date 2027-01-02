// The classes that the build makes for Android from calls of `extend` (`jni` of lith:ffi): the same as jni.ts makes at run time on a desktop, and a
// call whose definition is not written out is refused with its place.
import assert from "node:assert/strict";
import { test } from "node:test";

import { compileSource } from "./support/front-end.mjs";
import { extendedClasses } from "../src/driver/packaging/java-classes.ts";
import { extensionClass, extensionName } from "../../std/src/lith/jni-class.ts";

async function classesOf(source, extraFiles) {
  const fe = await compileSource(`import { jni } from "lith:ffi";\n${source}`, { stdClosure: true }, extraFiles, undefined, ["esnext", "lith.web", "lith", "lith.ffi"]);
  assert.ok(fe.ok, JSON.stringify(fe.diagnostics, undefined, 1));
  const { classes, errors } = extendedClasses(fe);
  return { classes, errors: errors.map(e => `${e.line}:${e.col} ${e.code} ${e.message.replace(/^.*?definition: /, "")}`) };
}

test("a definition that is written out gives the class that the program looks for", async () => {
  const { classes, errors } = await classesOf(`import { Timer } from "./parent.js";
const text = "java.lang.String?", none = [] as const;
export const made = [
  Timer.extend({ arguments: ["long", text], methods: {
    run: { arguments: none, return: "void", timeout: 0, call() {} },
    again: { name: "run", arguments: ["int[]", "java.util.Map$Entry"], return: text, call: self => self.type },
  } }),
  jni.find("a.Plain").extend({ arguments: [], methods: {} }),
];
export function inside(): void { using c = jni.find("a.In").extend({ arguments: [], methods: { m: { arguments: [], return: "boolean", call: () => true } } }); void c; }
class Other { extend(name: string): string { return name; } }
new Other().extend("no class of Java");
`, { "parent.ts": `import { jni } from "lith:ffi";\nexport const Timer = jni.find("java.util.Timer");\n` });
  assert.deepEqual(errors, []);
  const want = [
    { parent: "java.util.Timer", create: "(JLjava/lang/String;)V", methods: [{ name: "run", descriptor: "()V" }, { name: "run", descriptor: "([ILjava/util/Map$Entry;)Ljava/lang/String;" }] },
    { parent: "a.Plain", create: "()V", methods: [] },
    { parent: "a.In", create: "()V", methods: [{ name: "m", descriptor: "()Z" }] },
  ];
  assert.deepEqual([...classes].sort(), want.map(e => [extensionName(e), extensionClass(e)]).sort());
});

test("what the build cannot read is an error that says what to write", async () => {
  const { classes, errors } = await classesOf(`const C = jni.find("a.C"), m = { arguments: [], return: "void", call() {} } as const, methods = { m } as const;
export function f(name: string, types: readonly string[]): void {
  C.extend({ arguments: types, methods: {} });
  C.extend({ arguments: [name], methods: {} });
  C.extend({ arguments: [], methods });
  C.extend({ arguments: [], methods: { m } });
  jni.find(name).extend({ arguments: [], methods: {} });
  C.extend({ arguments: ["java/lang/String"], methods: {} });
}
export const g = C.extend;
`);
  assert.equal(classes.size, 0);
  assert.deepEqual(errors, [
    "4:25 TSS1099 `arguments` must be written as an array of string literals",
    "5:26 TSS1099 `arguments` must be a string literal",
    "6:29 TSS1099 `methods` must be an object literal, without accessors and `this`",
    "7:40 TSS1099 `m` must be an object literal, without accessors and `this`",
    "8:3 TSS1099 the name given to `find` must be a string literal",
    '9:3 TSS1099 "java/lang/String" is not a type of Java as it is written here: "int", "java.lang.String", "java.util.Map$Entry", "byte[]", and "java.lang.String?" for one that can be null',
    "11:18 TSS1099 call it directly",
  ]);
});
