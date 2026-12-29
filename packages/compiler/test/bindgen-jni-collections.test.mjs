// BE-7.1 (B80.1): an argument for a concrete java.util collection is an object of that class. The JNI bridge builds what the
// table names and passes it to a method whose descriptor asks for the declared class; JNI does not check the argument.
// Running the table on a JVM: not here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { reachable } from "../src/bindgen/closure.ts";
import { parseIr } from "../src/bindgen/ir.ts";
import { emitJni } from "../src/bindgen/jvm/jni-emit.ts";
import { ACC } from "../src/bindgen/jvm/jvm-class.ts";
import { lowerJvm } from "../src/bindgen/jvm/jvm-lower.ts";

const U = "java/util/";
/** The table of a class with one static method `take` of a parameter of the generic JVM type `type`. */
function table(type) {
  const desc = `(${type.replace(/<.*>/, "")})V`;
  const take = { access: ACC.PUBLIC | ACC.STATIC, name: "take", desc, signature: `(${type})V`, annotations: [], paramAnnotations: [], constant: undefined, exceptions: [], paramNames: undefined };
  const cls = { major: 52, access: ACC.PUBLIC, name: "p/Target", superName: "java/lang/Object", interfaces: [], signature: undefined, fields: [], methods: [take], annotations: [], inner: [] };
  const lowered = lowerJvm([cls], "m");
  const t = JSON.parse(emitJni(reachable(parseIr(lowered.doc), ["Target"]), ["Target"]));
  return { arg: t.methods["m:Target.take"]?.args[0].opt, classes: t.classes, skipped: lowered.skipped };
}

for (const [declared, built] of [["List", "ArrayList"], ["Collection", "ArrayList"], ["ArrayList", "ArrayList"],
  ["Set", "LinkedHashSet"], ["HashSet", "HashSet"], ["LinkedHashSet", "LinkedHashSet"]]) {
  test(`a ${declared} argument is built as ${built}`, () => {
    const t = table(`L${U}${declared}<Ljava/lang/String;>;`);
    assert.deepEqual(t.arg, { list: U + built, of: { opt: "string" } });
    assert.ok(t.classes.includes(U + built), "the class is resolved with the module's others");
  });
}
for (const [declared, built] of [["Map", "LinkedHashMap"], ["HashMap", "HashMap"], ["LinkedHashMap", "LinkedHashMap"]]) {
  test(`a ${declared} argument is built as ${built}`, () => {
    const t = table(`L${U}${declared}<Ljava/lang/String;Ljava/lang/Integer;>;`);
    assert.deepEqual(t.arg, { map: U + built, key: "string", value: { opt: { box: "I" } } });
    assert.ok(t.classes.includes(U + built));
  });
}

test("nested collections keep the class of every level", () => {
  const t = table(`L${U}LinkedHashMap<Ljava/lang/String;L${U}List<L${U}LinkedHashSet<Ljava/lang/Long;>;>;>;`);
  assert.deepEqual(t.arg, { map: U + "LinkedHashMap", key: "string",
    value: { opt: { list: U + "ArrayList", of: { opt: { list: U + "LinkedHashSet", of: { opt: { box: "J" } } } } } } });
});

test("a collection class the bridge does not build is refused", () => {
  const t = table(`L${U}TreeMap<Ljava/lang/String;Ljava/lang/String;>;`);
  assert.equal(t.arg, undefined);
  assert.ok(t.skipped.some((s) => /java\.util\.TreeMap is not in the input/.test(s)), t.skipped.join("\n"));
});
