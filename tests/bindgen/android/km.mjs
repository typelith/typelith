// Hand-encoded Kotlin metadata for the android fixtures (no kotlinc here): what kotlinc would write for
//
//   class Store(val name: String) {                    // d1 in UTF-8 mode, a predefined string, a type table
//     var label: String?
//     suspend fun fetch(key: String): String?
//     fun tags(): List<String>
//     fun count(key: String): Int                      // no JVM descriptor in the metadata
//     fun put(key: String, value: String?)
//     internal fun debugDump()
//     companion object { fun open(path: String): Store }
//   }
//   object Registry { fun size(): Int; val names: List<String?> }   // members on INSTANCE, no JVM descriptors
//   // Store.kt (file facade StoreKt; d1 in the legacy 7-bit packing)
//   fun defaultStore(): Store?
//   suspend fun warmUp()
//   val version: Int
//
// and the Java sources that carry it (`@kotlin.Metadata` on Kotlin-shaped classes), which build-fixtures.mjs compiles
// with javac. The test re-derives the sources from this module and compares them with the checked-in ones.

/** A writer of protobuf messages. */
class PbWriter {
  out = [];
  varint(v) {
    let x = v < 0 ? BigInt.asUintN(64, BigInt(v)) : BigInt(v);
    do {
      const b = Number(x & 0x7fn);
      x >>= 7n;
      this.out.push(x === 0n ? b : b | 0x80);
    } while (x !== 0n);
    return this;
  }
  int(field, v) { return this.varint(field << 3).varint(v); }
  msg(field, m) {
    const bytes = m instanceof PbWriter ? m.out : [...m];
    this.varint((field << 3) | 2).varint(bytes.length);
    this.out.push(...bytes);
    return this;
  }
  str(field, s) { return this.msg(field, new TextEncoder().encode(s)); }
  bytes() { return new Uint8Array(this.out); }
}

/** `d1` in UTF-8 mode (what current kotlinc writes): U+0000 then one char per byte. */
export const encodeD1 = bytes => ["\u0000" + String.fromCharCode(...bytes)];

/** The legacy 7-to-8 packing (BitEncoding.encode8to7 + addModuloByte(…, 1)): the bit stream of the bytes, LSB first, in 7-bit groups. */
export function encodeD1Legacy(bytes) {
  let s = "";
  for (let g = 0; g < Math.ceil((bytes.length * 8) / 7); g++) {
    let v = 0;
    for (let k = 0; k < 7; k++) {
      const bit = g * 7 + k;
      if ((((bytes[bit >>> 3] ?? 0) >>> (bit & 7)) & 1) !== 0) v |= 1 << k;
    }
    s += String.fromCharCode((v + 1) & 0x7f);
  }
  return s;
}

export const W = () => new PbWriter();
const PUBLIC = 6; // visibility public << 1
const SUSPEND = 1 << 13;
const PROP_VAL = 518; // public | HAS_GETTER
const PROP_VAR = 518 | (1 << 8) | (1 << 10); // | IS_VAR | HAS_SETTER
const INTERNAL = 0;
const COMPANION_KIND = 6 << 6;
const OBJECT_KIND = 5 << 6;

export const type = (cls, nullable = false, args = []) => {
  const t = W().int(6, cls);
  if (nullable) t.int(3, 1);
  for (const a of args) t.msg(2, W().msg(2, a));
  return t;
};
export const sig = (name, desc) => { const s = W(); if (name !== undefined) s.int(1, name); if (desc !== undefined) s.int(2, desc); return s; };
export const param = (name, t) => W().int(2, name).msg(3, t);

function store() {
  const d2 = ["com/example/sensors/Store", "Companion", "name", "kotlin/String", "label", "fetch", "key", "tags", "kotlin/collections/List",
    "getName", "()Ljava/lang/String;", "getLabel", "setLabel", "(Ljava/lang/String;)V", "(Ljava/lang/String;Lkotlin/coroutines/Continuation;)Ljava/lang/Object;",
    "()Ljava/util/List;", "count", "kotlin/Int", "(Ljava/lang/String;)I", "put", "value", "(Ljava/lang/String;Ljava/lang/String;)V",
    "debugDump", "debugDump$sensors", "()V", "kotlin/Unit"];
  const S = (s) => { const i = d2.indexOf(s); if (i < 0) throw new Error(s); return i; };
  // StringTableTypes: indices 0..2 plain, 3 the predefined "kotlin/String", the rest plain (no record)
  const table = W().msg(1, W().int(1, 3)).msg(1, W().int(2, 14));
  const cls = W()
    .int(1, PUBLIC)
    .int(3, S("com/example/sensors/Store"))
    .int(4, S("Companion"))
    .msg(8, W().int(1, PUBLIC).msg(2, param(S("name"), type(S("kotlin/String")))).msg(100, sig(undefined, S("(Ljava/lang/String;)V"))))
    .msg(9, W().int(9, PUBLIC | SUSPEND).int(2, S("fetch")).msg(3, type(S("kotlin/String"), true)).msg(6, param(S("key"), type(S("kotlin/String"))))
      .msg(100, sig(undefined, S("(Ljava/lang/String;Lkotlin/coroutines/Continuation;)Ljava/lang/Object;"))))
    .msg(9, W().int(9, PUBLIC).int(2, S("tags")).msg(3, type(S("kotlin/collections/List"), false, [type(S("kotlin/String"))]))
      .msg(100, sig(undefined, S("()Ljava/util/List;"))))
    // no JVM descriptor (kotlinc leaves out the default mapping): matched by name and arity
    .msg(9, W().int(9, PUBLIC).int(2, S("count")).msg(3, type(S("kotlin/Int"))).msg(6, param(S("key"), type(S("kotlin/String")))))
    .msg(9, W().int(9, PUBLIC).int(2, S("put")).msg(3, type(S("kotlin/Unit")))
      .msg(6, param(S("key"), type(S("kotlin/String")))).msg(6, param(S("value"), type(S("kotlin/String"), true)))
      .msg(100, sig(undefined, S("(Ljava/lang/String;Ljava/lang/String;)V"))))
    .msg(9, W().int(9, INTERNAL).int(2, S("debugDump")).msg(3, type(S("kotlin/Unit"))).msg(100, sig(S("debugDump$sensors"), S("()V"))))
    .msg(10, W().int(11, PROP_VAL).int(2, S("name")).msg(3, type(S("kotlin/String")))
      .msg(100, W().msg(3, sig(S("getName"), S("()Ljava/lang/String;")))))
    // label's type comes from the class's type table (#0: String?)
    .msg(10, W().int(11, PROP_VAR).int(2, S("label")).int(9, 0)
      .msg(100, W().msg(3, sig(S("getLabel"), S("()Ljava/lang/String;"))).msg(4, sig(S("setLabel"), S("(Ljava/lang/String;)V")))))
    .msg(30, W().msg(1, type(S("kotlin/String"), true)));
  return { k: 1, d1: encodeD1(delimited(table, cls)), d2 };
}

function companion() {
  const d2 = ["com/example/sensors/Store.Companion", "open", "path", "kotlin/String", "com/example/sensors/Store", "(Ljava/lang/String;)Lcom/example/sensors/Store;"];
  const cls = W().int(1, PUBLIC | COMPANION_KIND).int(3, 0)
    .msg(9, W().int(9, PUBLIC).int(2, 1).msg(3, type(4)).msg(6, param(2, type(3))).msg(100, sig(undefined, 5)));
  return { k: 1, d1: encodeD1(delimited(W(), cls)), d2 };
}

function registry() {
  const d2 = ["com/example/sensors/Registry", "size", "kotlin/Int", "names", "kotlin/collections/List", "kotlin/String"];
  const cls = W().int(1, PUBLIC | OBJECT_KIND).int(3, 0)
    .msg(9, W().int(9, PUBLIC).int(2, 1).msg(3, type(2)))
    .msg(10, W().int(11, PROP_VAL).int(2, 3).msg(3, type(4, false, [type(5, true)])));
  return { k: 1, d1: encodeD1(delimited(W(), cls)), d2 };
}

function facade() {
  const d2 = ["defaultStore", "com/example/sensors/Store", "()Lcom/example/sensors/Store;", "warmUp", "kotlin/Unit",
    "(Lkotlin/coroutines/Continuation;)Ljava/lang/Object;", "version", "kotlin/Int", "getVersion", "()I"];
  const pkg = W()
    .msg(3, W().int(9, PUBLIC).int(2, 0).msg(3, type(1, true)).msg(100, sig(undefined, 2)))
    .msg(3, W().int(9, PUBLIC | SUSPEND).int(2, 3).msg(3, type(4)).msg(100, sig(undefined, 5)))
    .msg(4, W().int(11, PROP_VAL).int(2, 6).msg(3, type(7)).msg(100, W().msg(3, sig(8, 9))));
  return { k: 2, d1: [encodeD1Legacy(delimited(W(), pkg))], d2 };
}

/** writeDelimitedTo(StringTableTypes) + the message. */
export function delimited(table, msg) {
  const t = table.bytes();
  const len = W().varint(t.length).bytes();
  return new Uint8Array([...len, ...t, ...msg.bytes()]);
}

export const METADATA = { store: store(), companion: companion(), registry: registry(), facade: facade() };

const jstr = (s) => '"' + [...s].map((c) => {
  const x = c.charCodeAt(0);
  // octal escapes: Java rewrites \uXXXX before lexing, so \u000a / \u0022 would end the literal
  return x >= 0x20 && x < 0x7f && c !== '"' && c !== "\\" ? c : x < 0x100 ? "\\" + x.toString(8).padStart(3, "0") : "\\u" + x.toString(16).padStart(4, "0");
}).join("") + '"';
const annotation = (m, indent) => `${indent}@Metadata(mv = {1, 9, 0}, k = ${m.k}, xi = 48,\n${indent}    d1 = {${m.d1.map(jstr).join(", ")}},\n` +
  `${indent}    d2 = {${m.d2.map(jstr).join(", ")}})`;

/** The Java sources of the Kotlin-shaped fixture classes, by path under src/. */
export function kotlinSources() {
  const { store: s, companion: c, registry: r, facade: f } = METADATA;
  return {
    "com/example/sensors/Store.java": `// GENERATED by tests/bindgen/android/build-fixtures.mjs from km.mjs: the shape kotlinc gives class Store (see km.mjs).
package com.example.sensors;

import java.util.List;
import kotlin.Metadata;
import kotlin.coroutines.Continuation;

${annotation(s, "")}
public final class Store {
  public static final Companion Companion = new Companion();
  private String label;

  public Store(String name) {}

  public final String getName() { return null; }

  public final String getLabel() { return label; }

  public final void setLabel(String value) { label = value; }

  public final Object fetch(String key, Continuation<? super String> $completion) { return null; }

  public final List<String> tags() { return null; }

  public final int count(String key) { return 0; }

  public final void put(String key, String value) {}

  public final void debugDump$sensors() {}

  public final void undescribed() {}

${annotation(c, "  ")}
  public static final class Companion {
    private Companion() {}

    public final Store open(String path) { return null; }
  }
}
`,
    "com/example/sensors/Registry.java": `// GENERATED by tests/bindgen/android/build-fixtures.mjs from km.mjs: the shape kotlinc gives object Registry (see km.mjs).
package com.example.sensors;

import java.util.List;
import kotlin.Metadata;

${annotation(r, "")}
public final class Registry {
  public static final Registry INSTANCE = new Registry();

  private Registry() {}

  public final int size() { return 0; }

  public final List<String> getNames() { return null; }
}
`,
    "com/example/sensors/StoreKt.java": `// GENERATED by tests/bindgen/android/build-fixtures.mjs from km.mjs: the file facade kotlinc gives Store.kt (see km.mjs).
package com.example.sensors;

import kotlin.Metadata;
import kotlin.coroutines.Continuation;

${annotation(f, "")}
public final class StoreKt {
  private StoreKt() {}

  public static final Store defaultStore() { return null; }

  public static final Object warmUp(Continuation<? super Object> $completion) { return null; }

  public static final int getVersion() { return 1; }
}
`,
  };
}
