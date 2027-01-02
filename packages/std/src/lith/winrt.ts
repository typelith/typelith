// `winrt` of lith:ffi: the classes of the Windows Runtime, which are the newer system APIs of Windows, and objects that they call.
//
//   import { winrt } from "lith:ffi";
//   const PowerManager = winrt.find("Windows.System.Power.PowerManager");
//   const percent = PowerManager.staticProperty("RemainingChargePercent", "Int32");
//   percent.get(); // 100
//
// A method has the name of the documentation. Windows describes its own types in files that come with it, and what is declared here is
// compared with them when it is used first. Most of this is in windows.ts.
import { ComMember, type ComType } from "lith:internal:system";
import {
  functionsOf, handled, Implementation, inbox, makeDelegate, Member, register, typeOf, typesOf, valueType, VOID, WinrtObject, type AnyType,
  type ArgumentTypes, type Arguments, type DelegateType, type Functions, type Input, type Instance, type Method, type MethodDefinition, type Nobody,
  type Result, type ResultTypes, type Returned, type StaticMethod, type Thread, type ThreadOption, type Type,
} from "./windows.js";
import { patienceOf, type Registration } from "./calls.js";

export { box, fromPointer, Implementation, WinrtError, WinrtObject } from "./windows.js";
export type {
  AnyType, ArrayType, AsyncOptions, Cell, DelegateType, FunctionOptions, GenericType, Input, Instance, Method, MethodDefinition, OutType, Result, StaticMethod, StructType, Thread, ThreadOption, Value,
} from "./windows.js";

export interface ConstructorDefinition extends ThreadOption {
  /** The type of each argument. */
  readonly arguments: readonly AnyType[];
}
export type Constructor<C extends string, D extends ConstructorDefinition> = (...args: Arguments<D["arguments"]>) => Returned<D, Instance<C>>;
/** A property of an object as a pair of functions. */
export type Property<C extends string, T extends AnyType, D> = {
  get(object: WinrtObject<C>): Returned<D, Result<T>>;
  set(object: WinrtObject<C>, value: Input<T>): Returned<D, void>;
};
export type StaticProperty<T extends AnyType, D> = {
  get(): Returned<D, Result<T>>;
  set(value: Input<T>): Returned<D, void>;
};
interface AnyProperty { get(...args: unknown[]): unknown; set(...args: unknown[]): unknown }
type Handler<T extends AnyType> = Exclude<Input<T>, WinrtObject<never> | null>;
/** Has a function called for each event of an object, until the subscription ends. */
export type Event<C extends string, T extends AnyType, D> = (object: WinrtObject<C>, handler: Handler<T>) => Returned<D, Subscription>;
export type StaticEvent<T extends AnyType, D> = (handler: Handler<T>) => Returned<D, Subscription>;
export interface EventOptions extends ThreadOption {
  /** How many milliseconds another thread of Windows waits for the handler, 5000 without it. With 0 it does not wait. */
  readonly timeout?: number;
}

/** A handler of an event. It ends with `close` or `using`, and only then: Windows holds it. */
export class Subscription implements Disposable {
  readonly #registration: Registration;
  #remove: (() => unknown) | undefined;
  /** @internal */
  constructor(registration: Registration, remove: () => unknown) {
    this.#registration = registration;
    this.#remove = remove;
  }
  /** The program ends even though it could still be called, until `ref`. */
  unref(): this { this.#registration.keep(false); return this; }
  ref(): this { this.#registration.keep(true); return this; }
  /** The handler is not called any more. With `thread`, Windows is told a little later. */
  close(): void {
    const remove = this.#remove;
    this.#remove = undefined;
    this.#registration.end();
    remove?.();
  }
  [Symbol.dispose](): void { this.close(); }
}

const METHOD = 0, STATIC = 1, CONSTRUCTOR = 2;

/** A class or an interface. */
export class WinrtClass<C extends string> {
  readonly name: C;
  readonly #type: ComType;
  /** @internal */
  constructor(name: C, type: ComType) {
    this.name = name;
    this.#type = type;
  }

  #member(name: string, types: readonly Type[], result: Type, kind: number): Member {
    return new Member(kind === CONSTRUCTOR ? `new ${this.name}` : `${this.name}.${name}`, types, result, kind === METHOD, false,
      () => ComMember.named(this.#type, name, typesOf(types), result.native, kind));
  }

  /** Whether this version of Windows has it. */
  get exists(): boolean { return this.#type.exists(); }

  /** A constructor as a function. Which one it is follows from the types of the arguments. */
  constructorMethod<const D extends ConstructorDefinition>(definition: D): Constructor<C, D>;
  /** @internal */
  constructorMethod(...args: Nobody): never;
  constructorMethod(definition: ConstructorDefinition): unknown {
    return this.#member("", definition.arguments.map(valueType), typeOf(this.name), CONSTRUCTOR).function(definition.thread);
  }

  /** A method as a function of the object and the arguments. Nothing is looked up before the first call. */
  method<const D extends MethodDefinition>(name: string, definition: D): Method<C, D>;
  /** @internal */
  method(...args: Nobody): never;
  method(name: string, definition: MethodDefinition): unknown {
    return this.#member(name, definition.arguments.map(valueType), typeOf(definition.return), METHOD).function(definition.thread);
  }
  /** A method of the class itself. */
  staticMethod<const D extends MethodDefinition>(name: string, definition: D): StaticMethod<D>;
  /** @internal */
  staticMethod(...args: Nobody): never;
  staticMethod(name: string, definition: MethodDefinition): unknown {
    return this.#member(name, definition.arguments.map(valueType), typeOf(definition.return), STATIC).function(definition.thread);
  }

  #property(name: string, type: AnyType, kind: number, thread: Thread | undefined): AnyProperty {
    const of = valueType(type);
    return { get: this.#member("get_" + name, [], of, kind).function(thread), set: this.#member("put_" + name, [of], VOID, kind).function(thread) };
  }
  property<const T extends AnyType, const D extends ThreadOption = {}>(name: string, type: T, options?: D): Property<C, T, D>;
  /** @internal */
  property(...args: Nobody): never;
  property(name: string, type: AnyType, options?: ThreadOption): unknown { return this.#property(name, type, METHOD, options?.thread); }
  staticProperty<const T extends AnyType, const D extends ThreadOption = {}>(name: string, type: T, options?: D): StaticProperty<T, D>;
  /** @internal */
  staticProperty(...args: Nobody): never;
  staticProperty(name: string, type: AnyType, options?: ThreadOption): unknown { return this.#property(name, type, STATIC, options?.thread); }

  #event(name: string, type: AnyType, kind: number, options: EventOptions | undefined): (...args: unknown[]) => unknown {
    const plain = valueType(type), token = typeOf("EventRegistrationToken"), thread = options?.thread;
    if (plain.call === undefined) throw new TypeError(`"${plain.name}" is not the type of the handlers of an event: "TypedEventHandler<Windows.Foundation.Uri, Object>"`);
    const timeout = options?.timeout, handler = timeout === undefined ? plain : {
      ...plain, call: { ...plain.call, patience: patienceOf(`${this.name}.${name}`, timeout, plain.call.returned.code === "v" ? undefined : plain.call.returned.name) },
    };
    const add = this.#member("add_" + name, [plain], token, kind).function(thread), remove = this.#member("remove_" + name, [token], VOID, kind).function(thread);
    return (...args) => {
      const call = args.pop();
      if (typeof call !== "function") throw new TypeError(`The handler of ${this.name}.${name} must be a function`);
      const { object, registration } = makeDelegate(handler, call as (...args: unknown[]) => unknown, true, true), delegate = new WinrtObject(object, plain.name);
      const made = (token: unknown): Subscription => new Subscription(registration, () => remove(...args, token));
      const failed = (error: unknown): never => {
        registration.end();
        throw error;
      };
      try {
        const given = add(...args, delegate);
        return thread === undefined ? made(given) : (given as Promise<unknown>).then(made, failed);
      } catch (error) {
        return failed(error);
      } finally {
        delegate.close();
      }
    };
  }
  /** An event, whose handlers have the type of a delegate: `event("MapChanged", "MapChangedEventHandler<String, Object>")`. */
  event<const T extends AnyType, const D extends EventOptions = {}>(name: string, type: T, options?: D): Event<C, T, D>;
  /** @internal */
  event(...args: Nobody): never;
  event(name: string, type: AnyType, options?: EventOptions): unknown { return this.#event(name, type, METHOD, options); }
  /** An event of the class itself. */
  staticEvent<const T extends AnyType, const D extends EventOptions = {}>(name: string, type: T, options?: D): StaticEvent<T, D>;
  /** @internal */
  staticEvent(...args: Nobody): never;
  staticEvent(name: string, type: AnyType, options?: EventOptions): unknown { return this.#event(name, type, STATIC, options); }

  /**
   * An object that has this interface, and those that it requires, with functions of the program. The getter of a property has the name
   * `get_Size`, and its setter `put_Size`. A method without a function answers that it is not implemented.
   */
  implement<const A extends ArgumentTypes, const R extends ResultTypes>(methods: Functions<A, R>): Implementation<C | "Object">;
  /** @internal */
  implement(...args: Nobody): never;
  implement(methods: unknown): unknown {
    const list = handled(methods), handler = inbox().implement(this.#type, functionsOf(list));
    return new Implementation(handler.object()!, this.name, register(handler, list, false));
  }
}

/** A class or an interface by its name, which can be a generic one: `find("IVector<String>")`. It is looked up when it is used. */
export function find<const C extends string>(name: C): WinrtClass<C>;
/** @internal */
export function find(...args: Nobody): never;
export function find(name: string): unknown {
  const of = typeOf(name);
  if (!"@<{lm:r~".includes(of.code) || of.name === "IUnknown" || of.nullable && of.code !== "r") throw new TypeError(`"${name}" is no class and no interface`);
  return new WinrtClass(name, of.native);
}
/** A delegate for a function, where the function itself is not enough: one that `close` ends, or that does not keep the program running. */
export function delegate<const T extends string | DelegateType>(type: T, call: Handler<T>): Implementation<T extends DelegateType ? T["delegate"] : T extends string ? T : never>;
/** @internal */
export function delegate(...args: Nobody): never;
export function delegate(type: AnyType, call: unknown): unknown {
  const of = valueType(type);
  if (of.call === undefined) throw new TypeError(`"${of.name}" is no delegate`);
  const { object, registration } = makeDelegate(of, call as (...args: unknown[]) => unknown, false);
  return new Implementation(object, of.name, registration);
}
