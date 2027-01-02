// What `jni` of lith:ffi says to Java in Java's own forms: types as they are written in a definition, with their descriptors, and the classes
// it needs, as bytes of a class file: `lith.ffi.Callback`, which leads to the program, and a class that extends another one with functions of
// the program. jni.ts gives them to the Java VM of a desktop. Android takes no class files at run time, so the build puts them into the
// application. It cannot import this library: tools/gen.mjs copies this file to packages/compiler/src/driver/packaging/jni-class.gen.ts.
//
// The code of all methods is straight, without a branch, so it needs no stack maps. Java 8 and later read it.

const PUBLIC = 1, PRIVATE = 2, PROTECTED = 4, STATIC = 8, FINAL = 16, SUPER = 32, NATIVE = 256, SYNTHETIC = 4096;
const JAVA_8 = 52;
/** The index of a method on the calls that have its `java.lang.reflect.Method` instead. */
const NO_INDEX = 0;

const OBJECT = "java/lang/Object", CALLBACK = "lith/ffi/Callback";
const CALL = "(JLjava/lang/reflect/Method;ILjava/lang/Object;[Ljava/lang/Object;)Ljava/lang/Object;";

/** The class that stands for a primitive, and the primitive. */
function boxOf(type: string): readonly [string, string] | undefined {
  switch (type) {
    case "Z": return ["Boolean", "boolean"];
    case "B": return ["Byte", "byte"];
    case "C": return ["Character", "char"];
    case "S": return ["Short", "short"];
    case "I": return ["Integer", "int"];
    case "J": return ["Long", "long"];
    case "F": return ["Float", "float"];
    case "D": return ["Double", "double"];
    default: return undefined;
  }
}

const u2 = (n: number): number[] => [n >> 8 & 255, n & 255];
const u4 = (n: number): number[] => [n >>> 24, n >> 16 & 255, n >> 8 & 255, n & 255];
/** The UTF-8 of class files: each unit for itself, and two bytes for NUL. */
function utf8(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c > 0 && c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | c >> 6, 0x80 | c & 63);
    else out.push(0xe0 | c >> 12, 0x80 | c >> 6 & 63, 0x80 | c & 63);
  }
  return out;
}

/** The types of the parameters, and of the result, in the descriptor of a method. */
function typesOf(descriptor: string): string[] {
  return Array.from(descriptor.matchAll(/\[*(?:[ZBCSIJFDV]|L[^;]+;)/g), m => m[0]);
}
const slots = (type: string): number => type === "J" || type === "D" ? 2 : 1;
/** How a class is named where an array can stand too. */
const classOf = (type: string): string => type.startsWith("L") ? type.slice(1, -1) : type;

/** A type as it is written in a definition of `jni`, such as `java.lang.String?`. */
export interface Type {
  /** As it was written, without the `?` at the end */
  readonly name: string;
  readonly descriptor: string;
  readonly nullable: boolean;
  /** The letter of a primitive and of the class that stands for it, `s` for a string, `L` for an object, `[` for an array, `V` for void */
  readonly code: string;
  /** For a number: what an integer is less than, Infinity for those with a fraction. 0 for everything else. */
  readonly limit: number;
  /** The type of the elements of an array */
  readonly of: Type | undefined;
}
/** The letter of a primitive. */
function primitiveOf(name: string): string | undefined {
  switch (name) {
    case "boolean": return "Z";
    case "byte": return "B";
    case "char": return "C";
    case "short": return "S";
    case "int": return "I";
    case "long": return "J";
    case "float": return "F";
    case "double": return "D";
    case "void": return "V";
    default: return undefined;
  }
}
/** The code of a class that is a value here. */
function valueOf(name: string): string | undefined {
  switch (name) {
    case "java.lang.Character": return "C";
    case "java.lang.Integer": return "I";
    case "java.lang.String": return "s";
    case "java.lang.Boolean": case "java.lang.Byte": case "java.lang.Short": case "java.lang.Long": case "java.lang.Float": case "java.lang.Double": return primitiveOf(name.slice(10).toLowerCase());
    default: return undefined;
  }
}
function limitOf(code: string): number {
  switch (code) {
    case "B": return 2 ** 7;
    case "S": return 2 ** 15;
    case "I": return 2 ** 31;
    case "F": case "D": return Infinity;
    default: return 0;
  }
}
export function typeOf(text: string): Type {
  const nullable = text.endsWith("?"), name = nullable ? text.slice(0, -1) : text;
  if (name.endsWith("[]")) {
    const of = typeOf(name.slice(0, -2));
    if (of.code === "V") bad(text);
    return { name, nullable, descriptor: "[" + of.descriptor, code: "[", limit: 0, of };
  }
  const primitive = primitiveOf(name);
  if (primitive !== undefined ? nullable : !/^[^\s./;[<?]+(\.[^\s./;[<?]+)*$/.test(name)) bad(text);
  const code = primitive ?? valueOf(name) ?? "L";
  return { name, nullable, descriptor: primitive ?? `L${name.replaceAll(".", "/")};`, code, limit: limitOf(code), of: undefined };
}
export function bad(text: string): never {
  throw new TypeError(`"${text}" is not a type of Java as it is written here: "int", "java.lang.String", "java.util.Map$Entry", "byte[]", and "java.lang.String?" for one that can be null`);
}
/** The type of a value, so not `void`. */
export function valueType(text: string): Type {
  const type = typeOf(text);
  return type.code === "V" ? bad(text) : type;
}
export const descriptorOf = (parameters: readonly Type[], result: string): string => `(${parameters.map(t => t.descriptor).join("")})${result}`;

/** A class file while it is written. */
class ClassWriter {
  #pool: number[] = [];
  #count = 1;
  readonly #index = new Map<string, number>();
  readonly #members: [number[], number[]] = [[], []];
  readonly #counts: [number, number] = [0, 0];

  #constant(key: string, bytes: number[]): number {
    const known = this.#index.get(key);
    if (known !== undefined) return known;
    for (const b of bytes) this.#pool.push(b);
    this.#index.set(key, this.#count);
    return this.#count++;
  }
  text(text: string): number {
    const bytes = utf8(text);
    return this.#constant("t" + text, [1, ...u2(bytes.length), ...bytes]);
  }
  type(name: string): number {
    return this.#constant("c" + name, [7, ...u2(this.text(name))]);
  }
  #member(tag: number, owner: string, name: string, descriptor: string): number[] {
    const pair = this.#constant(`n${name} ${descriptor}`, [12, ...u2(this.text(name)), ...u2(this.text(descriptor))]);
    return u2(this.#constant(`${tag}${owner} ${name} ${descriptor}`, [tag, ...u2(this.type(owner)), ...u2(pair)]));
  }
  field(owner: string, name: string, descriptor: string): number[] { return this.#member(9, owner, name, descriptor); }
  method(owner: string, name: string, descriptor: string): number[] { return this.#member(10, owner, name, descriptor); }

  addField(access: number, name: string, descriptor: string): void {
    this.#add(0, [...u2(access), ...u2(this.text(name)), ...u2(this.text(descriptor)), 0, 0]);
  }
  /** `code` is missing for a native method. `locals` counts the slots of the parameters. */
  addMethod(access: number, name: string, descriptor: string, stack = 0, locals = 0, code?: number[]): void {
    const head = [...u2(access), ...u2(this.text(name)), ...u2(this.text(descriptor))];
    if (code === undefined) return this.#add(1, [...head, 0, 0]);
    this.#add(1, [...head, 0, 1, ...u2(this.text("Code")), ...u4(code.length + 12), ...u2(stack), ...u2(locals), ...u4(code.length), ...code, 0, 0, 0, 0]);
  }
  #add(kind: 0 | 1, bytes: number[]): void {
    for (const b of bytes) this.#members[kind].push(b);
    this.#counts[kind]++;
  }

  finish(name: string, parent: string, interfaces: readonly string[]): Uint8Array {
    const head = [...u2(PUBLIC | FINAL | SUPER | SYNTHETIC), ...u2(this.type(name)), ...u2(this.type(parent)), ...u2(interfaces.length), ...interfaces.flatMap(i => u2(this.type(i)))];
    const parts = [[0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, JAVA_8], u2(this.#count), this.#pool, head,
      u2(this.#counts[0]), this.#members[0], u2(this.#counts[1]), this.#members[1], [0, 0]];
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const part of parts) for (const b of part) out[at++] = b;
    return out;
  }
}

// The instructions, by their names in the specification of the VM. Those that load and return a long, a float, a double and an object follow
// that for an int.
const ACONST_NULL = 1, SIPUSH = 17, ILOAD = 21, LLOAD = 22, ALOAD = 25, AASTORE = 83, POP = 87, DUP = 89, IRETURN = 172, ARETURN = 176, RETURN = 177, GETFIELD = 180,
  PUTFIELD = 181, INVOKEVIRTUAL = 182, INVOKESPECIAL = 183, INVOKESTATIC = 184, ANEWARRAY = 189, CHECKCAST = 192, WIDE = 196;
const load = (type: string, slot: number): number[] => {
  const kind = "JFDL".indexOf(type.startsWith("[") ? "L" : type.charAt(0)), code = ILOAD + 1 + kind; // what is smaller than an int is one
  return slot < 256 ? [code, slot] : [WIDE, code, ...u2(slot)];
};
const push = (n: number): number[] => [SIPUSH, ...u2(n)];

/**
 * `lith.ffi.Callback`, which in Java would be:
 *
 *   public final class Callback implements java.lang.reflect.InvocationHandler, Runnable {
 *     private final long id;
 *     public Callback(long id) { this.id = id; }
 *     public Object invoke(Object self, Method method, Object[] args) { return call(id, method, 0, self, args); }
 *     public Object call(int index, Object self, Object[] args) { return call(id, null, index, self, args); }
 *     public void run() { call(id, null, 0, null, null); }
 *     protected void finalize() { collected(id); }
 *     private static native Object call(long id, Method method, int index, Object self, Object[] args);
 *     private static native void collected(long id);
 *   }
 */
export function callbackClass(): Uint8Array {
  const c = new ClassWriter();
  const id = [ALOAD, 0, GETFIELD, ...c.field(CALLBACK, "id", "J")];
  const native = [INVOKESTATIC, ...c.method(CALLBACK, "call", CALL)];
  c.addField(PRIVATE | FINAL, "id", "J");
  c.addMethod(PUBLIC, "<init>", "(J)V", 3, 3, [ALOAD, 0, INVOKESPECIAL, ...c.method(OBJECT, "<init>", "()V"),
    ALOAD, 0, LLOAD, 1, PUTFIELD, ...c.field(CALLBACK, "id", "J"), RETURN]);
  c.addMethod(PUBLIC, "invoke", "(Ljava/lang/Object;Ljava/lang/reflect/Method;[Ljava/lang/Object;)Ljava/lang/Object;", 6, 4,
    [...id, ALOAD, 2, ...push(NO_INDEX), ALOAD, 1, ALOAD, 3, ...native, ARETURN]);
  c.addMethod(PUBLIC, "call", "(ILjava/lang/Object;[Ljava/lang/Object;)Ljava/lang/Object;", 6, 4,
    [...id, ACONST_NULL, ...load("I", 1), ALOAD, 2, ALOAD, 3, ...native, ARETURN]);
  c.addMethod(PUBLIC, "run", "()V", 6, 1, [...id, ACONST_NULL, ...push(NO_INDEX), ACONST_NULL, ACONST_NULL, ...native, POP, RETURN]);
  c.addMethod(PROTECTED, "finalize", "()V", 2, 1, [...id, INVOKESTATIC, ...c.method(CALLBACK, "collected", "(J)V"), RETURN]);
  c.addMethod(PRIVATE | STATIC | NATIVE, "call", CALL);
  c.addMethod(PRIVATE | STATIC | NATIVE, "collected", "(J)V");
  return c.finish(CALLBACK, OBJECT, ["java/lang/reflect/InvocationHandler", "java/lang/Runnable"]);
}

/** A class that only has another name than `parent`, which has a constructor without arguments. Names have dots. */
export function namedClass(name: string, parent: string): Uint8Array {
  const c = new ClassWriter(), of = parent.replaceAll(".", "/");
  c.addMethod(PUBLIC, "<init>", "()V", 1, 1, [ALOAD, 0, INVOKESPECIAL, ...c.method(of, "<init>", "()V"), RETURN]);
  return c.finish(name.replaceAll(".", "/"), of, []);
}

/** A class that extends another one. Names have dots. */
export interface Extension {
  readonly parent: string;
  /** The descriptor of the constructor of `parent` to call. */
  readonly create: string;
  /** The methods with a function, in the order of their indices. */
  readonly methods: readonly { readonly name: string; readonly descriptor: string }[];
}
/** The name of the class for an extension: two that are alike have one class. */
export function extensionName(e: Extension): string {
  const text = [e.parent, e.create, ...e.methods.map(m => m.name + m.descriptor)].join("\n");
  // FNV-1a from two starts
  const hash = (start: number): string => {
    let h = start;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    return (h >>> 0).toString(16).padStart(8, "0");
  };
  return `lith.ffi.${e.parent.slice(e.parent.lastIndexOf(".") + 1)}_${hash(0x811c9dc5)}${hash(0x9747b28c)}`;
}
/**
 * The class for an extension. Its constructor takes the `lith.ffi.Callback` before the arguments of the other. It keeps that before it
 * calls the constructor of the parent, which may call a method already. Each method passes its arguments on as objects:
 *
 *   public int size() { return (Integer) callback.call(0, this, new Object[] {}); }
 */
export function extensionClass(e: Extension): Uint8Array {
  const c = new ClassWriter(), name = extensionName(e).replaceAll(".", "/"), parent = e.parent.replaceAll(".", "/");
  const callback = c.field(name, "callback", `L${CALLBACK};`);
  c.addField(PRIVATE | FINAL, "callback", `L${CALLBACK};`);

  let slot = 2;
  const code = [ALOAD, 0, ALOAD, 1, PUTFIELD, ...callback, ALOAD, 0];
  for (const type of typesOf(e.create).slice(0, -1)) {
    code.push(...load(type, slot));
    slot += slots(type);
  }
  code.push(INVOKESPECIAL, ...c.method(parent, "<init>", e.create), RETURN);
  c.addMethod(PUBLIC, "<init>", `(L${CALLBACK};${e.create.slice(1)}`, slot + 1, slot, code);

  e.methods.forEach((m, index) => {
    const types = typesOf(m.descriptor), result = types.pop() ?? "V", box = boxOf(result);
    const code = [ALOAD, 0, GETFIELD, ...callback, ...push(index), ALOAD, 0, ...push(types.length), ANEWARRAY, ...u2(c.type(OBJECT))];
    let slot = 1;
    types.forEach((type, i) => {
      code.push(DUP, ...push(i), ...load(type, slot));
      const of = boxOf(type);
      if (of !== undefined) code.push(INVOKESTATIC, ...c.method("java/lang/" + of[0], "valueOf", `(${type})Ljava/lang/${of[0]};`));
      code.push(AASTORE);
      slot += slots(type);
    });
    code.push(INVOKEVIRTUAL, ...c.method(CALLBACK, "call", "(ILjava/lang/Object;[Ljava/lang/Object;)Ljava/lang/Object;"));
    if (result === "V") code.push(POP, RETURN);
    else if (box === undefined) code.push(CHECKCAST, ...u2(c.type(classOf(result))), ARETURN);
    else code.push(CHECKCAST, ...u2(c.type("java/lang/" + box[0])), INVOKEVIRTUAL, ...c.method("java/lang/" + box[0], box[1] + "Value", "()" + result), IRETURN + 1 + "JFD".indexOf(result));
    c.addMethod(PUBLIC, m.name, m.descriptor, 8, slot, code);
  });
  return c.finish(name, parent, []);
}
