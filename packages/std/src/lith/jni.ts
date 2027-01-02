// `jni` of lith:ffi: the classes of a Java VM, and objects that Java calls.
//
//   import { jni } from "lith:ffi";
//   jni.start({ classPath: ["lib/barcodes.jar"] }); // on a desktop; an application for Android has a VM
//   const max = jni.find("java.lang.Math").staticMethod("max", { arguments: ["int", "int"], return: "int" });
//   max(3, 4); // 4, a number
//
// A type is a string literal, written as in Java, and the types of TypeScript follow from it (`Value`, `Input`). The code here reads the
// same text at run time: `write` and `read` are the only two places that know what a type means. Rust compares each value with the class
// it is for, so neither side gets anything of another type than the one that was declared.
//
// The last overload of a generic function takes `Nobody`, so no call means it (see dbus.ts). lith:ffi exports this file as one namespace,
// so a program without `jni` has nothing of it. The calls are made in Rust (crates/lith-jni-rt).
import { JniClass, JniFunctions, JniInbox, JniObject, JniValues, JniVm, type JniCallback, type JniMember } from "lith:internal:system";
import { callbackClass, extensionClass, extensionName } from "./jni-class.js";

// ---- Types

interface Plain {
  boolean: boolean;
  byte: number; short: number; int: number; float: number; double: number;
  long: bigint;
  char: string;
  "java.lang.Boolean": boolean;
  "java.lang.Byte": number; "java.lang.Short": number; "java.lang.Integer": number; "java.lang.Float": number; "java.lang.Double": number;
  "java.lang.Long": bigint;
  "java.lang.Character": string;
  "java.lang.String": string;
}
interface Elements {
  byte: Uint8Array; short: Int16Array; int: Int32Array; float: Float32Array; double: Float64Array;
  char: string;
}
/** What may also be given where an object is wanted: Java makes an object of it. */
interface Wider {
  long: bigint | number;
  "java.lang.Long": bigint | number;
  "java.lang.Object": JavaObject | string | boolean | bigint;
  "java.lang.CharSequence": JavaObject<"java.lang.CharSequence"> | string;
}
/** More arguments than any method has, so that an error of a call is not explained with this overload. */
type Nobody = [never, never, never, never, never, never, never, never, never, never, never, never];

/**
 * What a value of a Java type is in TypeScript: `Value<"int">` is `number`, and `Value<"java.util.List">` is
 * `Instance<"java.util.List">`. A type with `?` can also be null: `Value<"java.lang.String?">` is `string | null`.
 */
export type Value<T extends string> = string extends T ? unknown :
  T extends `${infer Of}?` ? Value<Of> | null :
  T extends `${infer Of}[]` ? Of extends keyof Elements ? Elements[Of] : Value<Of>[] :
  T extends keyof Plain ? Plain[T] : Instance<T>;
/** What may be given for a value of a Java type: a `long` also as a number, an array of Java for an array, and a string, a boolean or a bigint for a `java.lang.Object`. */
export type Input<T extends string> = string extends T ? unknown :
  T extends `${infer Of}?` ? Input<Of> | null :
  T extends `${infer Of}[]` ? (Of extends keyof Elements ? Elements[Of] : readonly Input<Of>[]) | JavaObject<T> :
  T extends keyof Wider ? Wider[T] : T extends keyof Plain ? Plain[T] : JavaObject<T>;
export type Result<T extends string> = T extends "void" ? void : Value<T>;
export type Arguments<A extends readonly string[]> = { -readonly [K in keyof A]: Input<A[K]> };
/** An object of a class or an interface. */
export type Instance<C extends string> = JavaObject<C | "java.lang.Object">;

/**
 * Where a call runs. Without it, on the thread of the program, which waits. `"pool"`: on a thread of its own, for a call that can take
 * long. `"main"`: on the main thread of Android, which its windows and views need. With either, the function returns a promise.
 */
export type Thread = "pool" | "main";
export interface ConstructorDefinition {
  /** The type of each parameter. */
  readonly arguments: readonly string[];
  readonly thread?: Thread;
}
export interface MethodDefinition extends ConstructorDefinition {
  /** The type of the result, or `"void"`. */
  readonly return: string;
}
type Returned<D, R> = D extends { readonly thread: Thread } ? Promise<R> : R;
export type Constructor<C extends string, D extends ConstructorDefinition> = (...args: Arguments<D["arguments"]>) => Returned<D, Instance<C>>;
export type StaticMethod<D extends MethodDefinition> = (...args: Arguments<D["arguments"]>) => Returned<D, Result<D["return"]>>;
export type Method<C extends string, D extends MethodDefinition> = (object: JavaObject<C>, ...args: Arguments<D["arguments"]>) => Returned<D, Result<D["return"]>>;

/** What a type means at run time. */
interface Type {
  /** As it was written, without the `?` at the end */
  readonly name: string;
  readonly descriptor: string;
  readonly nullable: boolean;
  /** The letter of a primitive and of the class that stands for it, `s` for a string, `L` for an object, `[` for an array, `V` for void */
  readonly code: string;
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
const INT64 = 1n << 63n;

function typeOf(text: string): Type {
  const nullable = text.endsWith("?"), name = nullable ? text.slice(0, -1) : text;
  if (name.endsWith("[]")) {
    const of = typeOf(name.slice(0, -2));
    if (of.code === "V") bad(text);
    return { name, nullable, descriptor: "[" + of.descriptor, code: "[", of };
  }
  const primitive = primitiveOf(name);
  if (primitive !== undefined ? nullable : !/^[^\s./;[<?]+(\.[^\s./;[<?]+)*$/.test(name)) bad(text);
  return { name, nullable, descriptor: primitive ?? `L${name.replaceAll(".", "/")};`, code: primitive ?? valueOf(name) ?? "L", of: undefined };
}
function bad(text: string): never {
  throw new TypeError(`"${text}" is not a type of Java as it is written here: "int", "java.lang.String", "java.util.Map$Entry", "byte[]", and "java.lang.String?" for one that can be null`);
}
/** The type of a value, so not `void`. */
function valueType(text: string): Type {
  const type = typeOf(text);
  return type.code === "V" ? bad(text) : type;
}
const descriptorOf = (parameters: readonly Type[], result: string): string => `(${parameters.map(t => t.descriptor).join("")})${result}`;

/** The elements of an array of the primitive `code`, of which these are the bytes. */
function viewOf(code: string, bytes: Uint8Array): unknown {
  const { buffer, byteOffset: at, length } = bytes;
  switch (code) {
    case "J": {
      const view = new DataView(buffer, at, length);
      return Array.from({ length: length / 8 }, (_, i) => view.getBigInt64(i * 8, true));
    }
    case "S": return new Int16Array(buffer, at, length / 2);
    case "I": return new Int32Array(buffer, at, length / 4);
    case "F": return new Float32Array(buffer, at, length / 4);
    case "D": return new Float64Array(buffer, at, length / 8);
    default: return bytes;
  }
}
/** A `long`, if `value` is one: a bigint, or a number that is exact. */
function longOf(value: unknown): bigint | undefined {
  const long = typeof value === "number" && Number.isSafeInteger(value) && !Object.is(value, -0) ? BigInt(value) : value;
  return typeof long === "bigint" && long >= -INT64 && long < INT64 ? long : undefined;
}
/** The bytes of `value` if it has the elements for an array of the primitive `code`. */
function elementsOf(code: string, value: unknown): Uint8Array | undefined {
  if (code === "B" && value instanceof Uint8Array) return value;
  if (code === "S" && value instanceof Int16Array || code === "I" && value instanceof Int32Array
    || code === "F" && value instanceof Float32Array || code === "D" && value instanceof Float64Array) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (code === "J" && Array.isArray(value)) {
    const longs: readonly unknown[] = value, bytes = new DataView(new ArrayBuffer(longs.length * 8));
    for (let i = 0; i < longs.length; i++) {
      const long = longOf(longs[i]);
      if (long === undefined) return undefined;
      bytes.setBigInt64(i * 8, long, true);
    }
    return new Uint8Array(bytes.buffer);
  }
  return undefined;
}

// `instanceof` alone gives the type argument `any`, which is no type here.
const isObject = (value: unknown): value is JavaObject => value instanceof JavaObject;
/** Puts `value` into `out` as a `type`. */
function write(out: JniValues, type: Type, value: unknown, what: () => string): void {
  if (value === null && type.nullable) return out.putNull();
  if (isObject(value) && (type.code === "L" || type.code === "[")) return out.putObject(JavaObject.nativeOf(value));
  switch (type.code) {
    case "Z":
      if (typeof value === "boolean") return out.putBoolean(value);
      break;
    case "B": case "S": case "I": {
      const end = type.code === "B" ? 2 ** 7 : type.code === "S" ? 2 ** 15 : 2 ** 31;
      // -0 is no integer of Java
      if (typeof value === "number" && Number.isInteger(value) && value >= -end && value < end && !Object.is(value, -0)) return out.putNumber(value);
      break;
    }
    case "F": case "D":
      if (typeof value === "number") return out.putNumber(value);
      break;
    case "J": {
      const long = longOf(value);
      if (long !== undefined) return out.putLong(long);
      break;
    }
    case "C":
      if (typeof value === "string" && value.length === 1) return out.putText(value);
      break;
    case "s":
      if (typeof value === "string") return out.putText(value);
      break;
    case "L":
      // Java makes an object of these; Rust says if the class does not take it. A number could be one of six classes: see `box`.
      if (typeof value === "string") return out.putText(value);
      if (typeof value === "boolean") return out.putBoolean(value);
      if (typeof value === "bigint" && value >= -INT64 && value < INT64) return out.putLong(value);
      break;
    case "[": {
      const of = type.of!;
      if (of.code === "C" && of.descriptor === "C") {
        if (typeof value === "string") return out.putText(value);
      } else if (of.descriptor === "Z") {
        if (Array.isArray(value) && value.every(v => typeof v === "boolean")) return out.putElements(Uint8Array.from(value, v => v === true ? 1 : 0));
      } else if (of.descriptor.length === 1) {
        const bytes = elementsOf(of.code, value);
        if (bytes !== undefined) return out.putElements(bytes);
      } else if (Array.isArray(value)) {
        const items: readonly unknown[] = value;
        items.forEach((item, i) => { write(out, of, item, () => `Element ${i} of ${lower(what())}`); });
        return out.putList(items.length);
      }
    }
  }
  const want = value === null && type.code !== "V" && type.descriptor.length > 1 ? `${type.name}, and not null: "${type.name}?" takes null` : type.name;
  throw new TypeError(`${what()} must be ${want}${typeof value === "number" && type.code === "L" ? `; make one of a number with jni.box("java.lang.Integer", ${value})` : ""}`);
}
const lower = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);

/** The next value of `from`, which Rust made for a `type`. */
function read(from: JniValues, type: Type, what: () => string): unknown {
  if (type.code === "V") return undefined;
  if (type.descriptor.length > 1 && from.takeNull()) {
    if (type.nullable) return null;
    throw new TypeError(`${what()} is null: its type has to be "${type.name}?"`);
  }
  switch (type.code) {
    case "Z": return from.boolean();
    case "J": return from.long();
    case "C": case "s": return from.text();
    case "L": return new JavaObject(from.object(), type.name);
    case "[": {
      const of = type.of!;
      if (of.descriptor === "C") return from.text();
      if (of.descriptor === "Z") return Array.from(from.elements(), b => b !== 0);
      if (of.descriptor.length === 1) return viewOf(of.code, from.elements());
      const count = from.list(), list: unknown[] = [];
      for (let i = 0; i < count; i++) list.push(read(from, of, () => `Element ${i} of ${lower(what())}`));
      return list;
    }
    default: return from.number();
  }
}

// ---- Exceptions

/**
 * An exception of Java. `name` is its class, such as `java.io.IOException`, and `cause` what caused it. Throw one in a function that Java
 * calls, and Java gets an exception of that class.
 */
export class JavaException extends Error {
  /** What `printStackTrace` prints. Empty for an exception that was made here. */
  readonly javaStack: string;
  /** The exception itself, when it came from Java. */
  readonly object: JavaObject<"java.lang.Throwable" | "java.lang.Object"> | undefined;
  constructor(name: string, message?: string);
  /** @internal */
  constructor(name: string, message: string, javaStack: string, object: JavaObject<"java.lang.Throwable" | "java.lang.Object">, cause: unknown);
  constructor(name: string, message = "", javaStack = "", object?: JavaObject<"java.lang.Throwable" | "java.lang.Object">, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = name;
    this.javaStack = javaStack;
    this.object = object;
  }
}

/** The error for an exception, of which `values` has what Rust said. */
function thrown(values: JniValues, depth = 0): unknown {
  const exception = values.object(), known = state.passing.find(p => p.exception.isSame(exception));
  if (known !== undefined) return known.error;
  const name = values.text(), message = values.takeNull() ? "" : values.text(), stack = values.text();
  const object: Instance<"java.lang.Throwable"> = new JavaObject(exception, "java.lang.Throwable");
  let cause: unknown, of: JavaObject | null = null;
  if (depth < 16 && !state.asking) {
    state.asking = true;
    try {
      of = state.causeOf(object);
    } catch {
      // a class of the program's can throw here: then there is no cause
    }
    state.asking = false;
  }
  if (of !== null) cause = thrown(JavaObject.nativeOf(of).exception(), depth + 1);
  return new JavaException(name, message, stack, object, cause);
}
/** What Rust found, or the exception that `failed` has. */
function found<T>(result: T | undefined, failed: JniValues): T {
  if (result === undefined) throw thrown(failed);
  return result;
}

/** The exception of Java for what a function threw. */
function exceptionFor(error: unknown): JniObject {
  if (error instanceof JavaException) {
    if (error.object !== undefined) return JavaObject.nativeOf(error.object);
    try {
      const made = find(error.name).constructorMethod({ arguments: ["java.lang.String"] })(error.message);
      return JavaObject.nativeOf(made.as("java.lang.Throwable"));
    } catch {
      // no such exception with a message: the text says what was meant
    }
  }
  const exception = JavaObject.nativeOf(state.newRuntimeException(error instanceof Error ? `${error.name}: ${error.message}` : String(error)));
  state.passing.push({ exception, error });
  return exception;
}

// ---- Objects

/**
 * An object of Java. `C` is every class and interface that the program knows it to be. Java can collect it after `close` or `using`, or
 * after this one is collected, unless Java uses it itself. A class of generated code extends this one.
 */
export class JavaObject<C extends string = "java.lang.Object"> implements Disposable {
  readonly #native: JniObject;
  /** The type it was declared with; the class of the object can be one that extends it. */
  readonly type: string;
  /** Never set. It makes an object of several classes one of each of them. */
  readonly is?: (type: C) => void;

  /** The same object as one of a class that extends this one: `close` closes both. What it is not, the calls refuse. */
  constructor(object: JavaObject);
  /** @internal */
  constructor(native: JniObject, type: string);
  constructor(from: JavaObject | JniObject, type = "") {
    if (from instanceof JavaObject) {
      this.#native = from.#native;
      this.type = from.type;
    } else {
      this.#native = from;
      this.type = type;
    }
  }
  /** @internal */
  static nativeOf(object: { readonly type: string }): JniObject { return (object as JavaObject).#native; }

  /** The class of the object itself, as `getClass().getName()` gives it. */
  get className(): string { return this.#native.className(); }
  /**
   * The object as another type, or a `TypeError` when it is none: `as("java.util.List")` for a class or an interface that it has, and
   * `as("java.lang.String")` or `as("int")` for the value that it stands for. An array is copied.
   */
  as<const T extends string>(type: T): Value<T>;
  /** @internal */
  as(...args: Nobody): never;
  as(type: string): unknown {
    const to = valueType(type);
    return read(this.#native.convert(to.descriptor), to, () => "The object");
  }
  /** Whether both are the same object, as `==` is in Java. */
  isSame(other: JavaObject): boolean { return this.#native.isSame(other.#native); }
  /** What its `toString()` gives. */
  toString(): string { return state.textOf(this as unknown as JavaObject) ?? "null"; }
  /** The object cannot be used here any more. */
  close(): void { this.#native.close(); }
  [Symbol.dispose](): void { this.close(); }
}

/**
 * A new object of Java for a value: `box("java.lang.Integer", 5)` where a `java.lang.Object` is wanted, and `box("byte[]", bytes)`
 * for an array that Java fills; `as("byte[]")` reads it then.
 */
export function box<const T extends string>(type: T, value: Input<T>): Instance<T>;
/** @internal */
export function box(...args: Nobody): never;
export function box(type: string, value: unknown): unknown {
  const of = valueType(type), values = new JniValues();
  write(values, of, value, () => "The value");
  return new JavaObject(JniObject.make(values, of.descriptor), of.name);
}

// ---- The VM

export interface StartOptions {
  /** The jars and directories with the classes of the program. */
  readonly classPath?: readonly string[];
  /** The directory of a JDK or a Java runtime. Without it that of `JAVA_HOME`, else of the `java` on the `PATH`. */
  readonly home?: string;
  /** More options for the VM, such as `-Xmx512m`. */
  readonly options?: readonly string[];
}
/**
 * Starts the Java VM of this process, which then has it until it ends. It fails when Java is not found, and when there is a VM
 * already; an application for Android has one from the start.
 */
export function start(options: StartOptions = {}): void {
  JniVm.start(options.home ?? "", [...options.classPath ?? []], [...options.options ?? []]);
}
/** Whether this process has a Java VM. */
export function running(): boolean { return JniVm.running(); }

// ---- Members

const METHOD = 0, STATIC_METHOD = 1, CONSTRUCTOR = 2, SUPER = 3, GET = 4, SET = 5, STATIC_GET = 6, STATIC_SET = 7;

/** A member of a class, which is looked up when it is used first: the VM may not be there before. */
class Member {
  readonly #class: () => JniClass;
  readonly #name: string;
  readonly #descriptor: string;
  readonly #kind: number;
  #found: JniMember | undefined;
  constructor(class_: () => JniClass, name: string, descriptor: string, kind: number) {
    this.#class = class_;
    this.#name = name;
    this.#descriptor = descriptor;
    this.#kind = kind;
  }
  native(): JniMember {
    if (this.#found === undefined) {
      const failed = new JniValues();
      this.#found = found(this.#class().member(this.#name, this.#descriptor, this.#kind, failed), failed);
    }
    return this.#found;
  }
  /** Calls it with `values`, and reads the result. */
  call(values: JniValues, result: Type, what: () => string): unknown {
    const member = this.native();
    state.open++;
    try {
      member.call(values, receive);
      if (values.threw()) throw thrown(values);
      return read(values, result, what);
    } finally {
      state.over();
    }
  }
  async callElsewhere(values: JniValues, main: boolean, result: Type, what: () => string): Promise<unknown> {
    const member = this.native();
    // the main thread is reached by the class that the inbox brings
    if (main) inbox();
    state.open++;
    try {
      const done = await member.callElsewhere(values, main);
      if (done.threw()) throw thrown(done);
      return read(done, result, what);
    } finally {
      state.over();
    }
  }
}

/** A field of an object as a pair of functions. */
export type Field<C extends string, T extends string> = {
  get(object: JavaObject<C>): Value<T>;
  set(object: JavaObject<C>, value: Input<T>): void;
};
export type StaticField<T extends string> = {
  get(): Value<T>;
  set(value: Input<T>): void;
};
interface AnyField { get(object?: unknown): unknown; set(a: unknown, b?: unknown): void }

/** A class or an interface. */
export class JavaClass<C extends string> {
  readonly name: C;
  #found: JniClass | undefined;
  /** @internal */
  constructor(name: C) { this.name = name; }

  #native(): JniClass {
    if (this.#found === undefined) {
      const failed = new JniValues();
      this.#found = found(JniClass.find(this.name, failed), failed);
    }
    return this.#found;
  }
  #member(name: string, descriptor: string, kind: number): Member { return new Member(() => this.#native(), name, descriptor, kind); }
  #function(name: string, definition: ConstructorDefinition & { readonly return?: string }, kind: number): (...args: unknown[]) => unknown {
    const parameters = definition.arguments.map(valueType), result = typeOf(definition.return ?? (kind === CONSTRUCTOR ? this.name : bad(""))), thread = definition.thread;
    const member = this.#member(name, descriptorOf(parameters, kind === CONSTRUCTOR ? "V" : result.descriptor), kind), takesObject = kind === METHOD || kind === SUPER ? 1 : 0;
    const label = kind === CONSTRUCTOR ? "new " + this.name : `${this.name}.${name}`, what = (): string => "The result of " + label;
    const prepare = (args: readonly unknown[]): JniValues => {
      if (args.length !== parameters.length + takesObject) throw new TypeError(`${label} takes ${takesObject ? "an object and " : ""}${parameters.length} arguments, got ${args.length}`);
      const values = new JniValues();
      if (takesObject) putReceiver(values, args[0], label, this.name);
      parameters.forEach((type, i) => { write(values, type, args[i + takesObject], () => `Argument ${i + 1} of ${label}`); });
      return values;
    };
    if (thread === undefined) return (...args) => member.call(prepare(args), result, what);
    return async (...args) => member.callElsewhere(prepare(args), thread === "main", result, what);
  }

  /** A constructor as a function that makes an object. */
  constructorMethod<const D extends ConstructorDefinition>(definition: D): Constructor<C, D>;
  /** @internal */
  constructorMethod(...args: Nobody): never;
  constructorMethod(definition: ConstructorDefinition): unknown { return this.#function("<init>", definition, CONSTRUCTOR); }

  /** A method as a function of the object and the arguments. Nothing is looked up before the first call. */
  method<const D extends MethodDefinition>(name: string, definition: D): Method<C, D>;
  /** @internal */
  method(...args: Nobody): never;
  method(name: string, definition: MethodDefinition): unknown { return this.#function(name, definition, METHOD); }

  staticMethod<const D extends MethodDefinition>(name: string, definition: D): StaticMethod<D>;
  /** @internal */
  staticMethod(...args: Nobody): never;
  staticMethod(name: string, definition: MethodDefinition): unknown { return this.#function(name, definition, STATIC_METHOD); }

  /** The method as this very class has it, also for an object whose class overrides it: `super` in a function of `extend`. */
  superMethod<const D extends MethodDefinition>(name: string, definition: D): Method<C, D>;
  /** @internal */
  superMethod(...args: Nobody): never;
  superMethod(name: string, definition: MethodDefinition): unknown { return this.#function(name, definition, SUPER); }

  field<const T extends string>(name: string, type: T): Field<C, T>;
  /** @internal */
  field(...args: Nobody): never;
  field(name: string, type: string): unknown {
    const of = valueType(type), label = `${this.name}.${name}`, get = this.#member(name, of.descriptor, GET), set = this.#member(name, of.descriptor, SET);
    const field: AnyField = {
      get: object => {
        const values = new JniValues();
        putReceiver(values, object, label, this.name);
        return get.call(values, of, () => label);
      },
      set: (object, value) => {
        const values = new JniValues();
        putReceiver(values, object, label, this.name);
        write(values, of, value, () => label);
        set.call(values, VOID, () => label);
      },
    };
    return field;
  }
  staticField<const T extends string>(name: string, type: T): StaticField<T>;
  /** @internal */
  staticField(...args: Nobody): never;
  staticField(name: string, type: string): unknown {
    const of = valueType(type), label = `${this.name}.${name}`, get = this.#member(name, of.descriptor, STATIC_GET), set = this.#member(name, of.descriptor, STATIC_SET);
    const field: AnyField = {
      get: () => get.call(new JniValues(), of, () => label),
      set: value => {
        const values = new JniValues();
        write(values, of, value, () => label);
        set.call(values, VOID, () => label);
      },
    };
    return field;
  }

  /** An object that implements this interface with functions. What has no function here does what the interface itself does. */
  implement<const A extends ArgumentTypes, const R extends ResultTypes>(methods: Functions<A, R, []>): Implementation<C>;
  /** @internal */
  implement(...args: Nobody): never;
  implement(methods: unknown): unknown {
    const native = this.#native(), list = handled(methods), callback = register(native, list, ""), failed = new JniValues();
    return new Implementation(found(callback.implement(native, failed), failed), this.name, callback);
  }

  /**
   * A class that extends this one, with functions for some of its methods. `arguments` are those of the constructor to use. Each
   * function gets the object before its arguments.
   */
  extend<const P extends readonly string[], const A extends ArgumentTypes, const R extends ResultTypes>(
    definition: { readonly arguments: P; readonly methods: Functions<A, R, [object: Instance<C>]> },
  ): Extension<C, P>;
  /** @internal */
  extend(...args: Nobody): never;
  extend(definition: unknown): unknown {
    const { arguments: parameters, methods } = definition as { readonly arguments: readonly string[]; readonly methods: unknown };
    const types = parameters.map(valueType), list = handled(methods), create = descriptorOf(types, "V"), callback = register(this.#native(), list, this.name);
    const shape = { parent: this.name as string, create, methods: list.map(h => ({ name: h.name, descriptor: h.descriptor })) }, name = extensionName(shape), failed = new JniValues();
    // another thread of the program may have made it, and on Android the build has to
    const made = JniClass.find(name, failed) ?? JniClass.define(name, extensionClass(shape), failed) ?? found(JniClass.find(name, new JniValues()), failed);
    const member = new Member(() => made, "<init>", `(Llith/ffi/Callback;${create.slice(1)}`, CONSTRUCTOR), self = typeOf(this.name);
    return new Extension(callback, args => {
      if (args.length !== types.length) throw new TypeError(`new ${this.name} takes ${types.length} arguments, got ${args.length}`);
      const values = new JniValues();
      values.putObject(callback.object());
      types.forEach((type, i) => { write(values, type, args[i], () => `Argument ${i + 1} of new ${this.name}`); });
      return member.call(values, self, () => "The object");
    });
  }

  /** The `java.lang.Class` of it, for a method that wants one. */
  toObject(): Instance<"java.lang.Class"> { return new JavaObject(this.#native().object(), "java.lang.Class"); }
}
function putReceiver(values: JniValues, object: unknown, label: string, name: string): void {
  if (!isObject(object)) throw new TypeError(`The object of ${label} must be ${name}`);
  values.putObject(JavaObject.nativeOf(object));
}

/** A class or an interface by its name: `java.util.Map`, and `java.util.Map$Entry` for one inside another. It is looked up when it is used. */
export function find<const C extends string>(name: C): JavaClass<C>;
/** @internal */
export function find(...args: Nobody): never;
export function find(name: string): unknown {
  const type = typeOf(name);
  if (type.nullable || type.of !== undefined || primitiveOf(name) !== undefined) bad(name);
  return new JavaClass(name);
}

const VOID = typeOf("void");

/** What the program and Java are doing with each other. Every thread of the program has its own. */
class State {
  /** Errors of the program that are on their way through Java. They come out as they went in. */
  readonly passing: { readonly exception: JniObject; readonly error: unknown }[] = [];
  /** Calls, in either direction, that are not over. */
  open = 0;
  /** What has functions, by the number that its calls come with. */
  readonly targets = new Map<number, Target>();
  /** Where the calls arrive. It is there once something has functions. */
  inbox: JniInbox | undefined = undefined;
  /** How many want the program to keep running. */
  keeping = 0;
  /** An exception is being asked for its cause, which can end with another one. */
  asking = false;
  readonly causeOf = new JavaClass("java.lang.Throwable").method("getCause", { arguments: [], return: "java.lang.Throwable?" });
  readonly textOf = new JavaClass("java.lang.Object").method("toString", { arguments: [], return: "java.lang.String?" });
  readonly newRuntimeException = new JavaClass("java.lang.RuntimeException").constructorMethod({ arguments: ["java.lang.String"] });

  over(): void {
    if (--this.open === 0) this.passing.length = 0;
  }
}
const state = new State();

// ---- Java calls the program

export interface ArgumentTypes { readonly [name: string]: readonly string[] }
export interface ResultTypes { readonly [name: string]: string }
export type Received<A extends readonly string[]> = { -readonly [K in keyof A]: Value<A[K]> };
export type Answer<T extends string> = T extends "void" ? void : Input<T>;
/**
 * Functions for methods of Java. Java can call them on any thread, and they always run on the thread of the program. When Java calls on
 * that thread, because the program is inside a call to Java, the function runs at once. Another thread waits for it.
 */
export type Functions<A extends ArgumentTypes, R extends ResultTypes, O extends unknown[]> = { readonly [K in keyof A]: {
  /** The types of the parameters of the method. */
  readonly arguments: A[K];
  /** The name of the method, where the key is another: two methods can have one name. */
  readonly name?: string;
  /** What it throws is thrown to Java: a `JavaException` with its class, everything else as `java.lang.RuntimeException`. */
  call(...args: [...O, ...Received<A[K]>]): K extends keyof R ? Answer<R[K]> : never;
  /**
   * How many milliseconds another thread of Java waits, 5000 without it. The program can be inside a call that waits for that very
   * thread, and then only this ends it. With 0 the method must be `void`, and its caller goes on at once.
   */
  readonly timeout?: number;
  /** The result for a caller that has waited as long as `timeout`. Without it that caller gets a `java.lang.IllegalStateException`, or for `void` goes on. A warning is printed. */
  readonly otherwise?: K extends keyof R ? Answer<R[K]> : never;
} } & { readonly [K in keyof R]: { readonly return: R[K] } };

interface AnyFunction {
  readonly arguments: readonly string[]; readonly return: string; readonly name?: string; readonly timeout?: number; readonly otherwise?: unknown;
  call(...args: unknown[]): unknown;
}
interface Handled {
  readonly name: string;
  readonly descriptor: string;
  readonly parameters: readonly Type[];
  readonly returned: Type;
  readonly patience: number;
  readonly function: AnyFunction;
}
function handled(methods: unknown): Handled[] {
  const all = methods as { readonly [key: string]: AnyFunction };
  return Object.keys(all).map(key => {
    const f = all[key]!, name = f.name ?? key, parameters = f.arguments.map(valueType), result = typeOf(f.return), timeout = f.timeout ?? 5000;
    if (!(timeout >= 0 && timeout <= 0xffffffff)) throw new RangeError(`The timeout of ${name} must be a number of milliseconds`);
    if (timeout === 0 && result.code !== "V") throw new RangeError(`The timeout of ${name} must be more than 0: its caller waits for a ${result.name}`);
    return { name, parameters, returned: result, descriptor: descriptorOf(parameters, result.descriptor), patience: timeout === 0 ? -1 : timeout, function: f };
  });
}

interface Target {
  readonly methods: readonly Handled[];
  /** The class that is extended, whose functions get the object; "" for an interface */
  readonly parent: string;
}

function inbox(): JniInbox {
  if (state.inbox === undefined) {
    const failed = new JniValues();
    state.inbox = found(JniInbox.open(callbackClass(), receive, failed), failed);
  }
  return state.inbox;
}
function register(class_: JniClass, methods: readonly Handled[], parent: string): JniCallback {
  const functions = new JniFunctions(), failed = new JniValues();
  for (const m of methods) {
    const otherwise = new JniValues();
    if (m.function.otherwise !== undefined) write(otherwise, m.returned, m.function.otherwise, () => `The otherwise of ${m.name}`);
    functions.add(m.name, m.descriptor, m.patience, otherwise);
  }
  const callback = found(inbox().handler(class_, functions, parent !== "", failed), failed);
  state.targets.set(callback.id(), { methods, parent });
  return callback;
}

/** Something arrived. Nothing leaves this function as an exception. */
function receive(ticket: number): void {
  const call = state.inbox?.take(ticket);
  if (call === undefined) return;
  const target = state.targets.get(call.object()), method = call.method();
  if (method < 0) {
    state.targets.delete(call.object());
    return;
  }
  const m = target?.methods[method];
  state.open++;
  try {
    try {
      if (target === undefined || m === undefined) throw new JavaException("java.lang.IllegalStateException", "The program has closed this object");
      const values = call.values(), args: unknown[] = target.parent === "" ? [] : [new JavaObject(values.object(), target.parent)];
      m.parameters.forEach((type, i) => { args.push(read(values, type, () => `Argument ${i + 1} of ${m.name}`)); });
      const result = m.function.call(...args), answer = new JniValues();
      if (m.returned.code !== "V") write(answer, m.returned, result, () => "The result of " + m.name);
      call.answer(answer);
    } catch (e) {
      call.throw(exceptionFor(e));
    }
  } catch (e) {
    // only when Java cannot even make an exception: the caller hears that there is no answer
    console.error(`${m?.name ?? "A function"} could not answer Java:`, e);
  } finally {
    state.over();
  }
}

/** What has functions for Java. It ends with `close` or `using`, or when neither the program nor Java uses it any more. */
class Registration {
  readonly #callback: JniCallback;
  #kept = false;
  constructor(callback: JniCallback) { this.#callback = callback; }
  keep(keep: boolean): void {
    if (this.#kept === keep) return;
    this.#kept = keep;
    state.keeping += keep ? 1 : -1;
    if (state.keeping === (keep ? 1 : 0)) inbox().keepRunning(keep);
  }
  end(): void {
    this.keep(false);
    this.#callback.close();
    state.targets.delete(this.#callback.id());
  }
}

/** An object that implements an interface with functions of the program. */
export class Implementation<C extends string> extends JavaObject<C | "java.lang.Object"> {
  readonly #registration: Registration;
  /** @internal */
  constructor(native: JniObject, type: string, callback: JniCallback) {
    super(native, type);
    this.#registration = new Registration(callback);
  }
  /** The program keeps running to be called, until `unref` or `close`. Without this it ends when it has nothing else to do. */
  ref(): this { this.#registration.keep(true); return this; }
  unref(): this { this.#registration.keep(false); return this; }
  /** Java gets a `java.lang.IllegalStateException` when it still calls the object. */
  override close(): void {
    this.#registration.end();
    super.close();
  }
}

/** A class that extends one of Java with functions of the program. */
export class Extension<C extends string, P extends readonly string[]> implements Disposable {
  readonly #registration: Registration;
  readonly #create: (args: readonly unknown[]) => unknown;
  /** @internal */
  constructor(callback: JniCallback, create: (args: readonly unknown[]) => unknown) {
    this.#registration = new Registration(callback);
    this.#create = create;
  }
  /** A new object of the class. */
  create(...args: Arguments<P>): Instance<C>;
  /** @internal */
  create(...args: [...Nobody, never]): never;
  create(...args: unknown[]): unknown { return this.#create(args); }
  /** As `ref` of an `Implementation`. */
  ref(): this { this.#registration.keep(true); return this; }
  unref(): this { this.#registration.keep(false); return this; }
  /** The objects stay. Java gets a `java.lang.IllegalStateException` when it calls a method that has a function. */
  close(): void { this.#registration.end(); }
  [Symbol.dispose](): void { this.close(); }
}
