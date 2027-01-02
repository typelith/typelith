// `wincom` of lith:ffi: the interfaces of COM, which the shell and many other parts of Windows are made of.
//
//   import { wincom } from "lith:ffi";
//   const IShellLinkW = wincom.find("000214F9-0000-0000-C000-000000000046");
//   const setPath = IShellLinkW.method(20, { arguments: ["PCWSTR"], return: "void" });
//   using link = wincom.create("00021401-0000-0000-C000-000000000046", IShellLinkW);
//   setPath(link, "C:\\Windows\\notepad.exe");
//
// An interface is an identifier and a table of entries, and nothing at run time knows what an entry takes: a wrong one cannot be found.
// `lith bindgen winmd` writes the declarations from the metadata of Microsoft. Most of this is in windows.ts.
import { ComObject as NativeObject, ComValues } from "lith:internal:system";
import {
  inside, open, receive, thrown, Variant, WincomInterface, WinrtObject,
  type AnyInterface, type Input, type Nobody, type Returned, type ThreadOption,
} from "./windows.js";

export { fromPointer, Implementation, Variant, WincomError, WincomInterface, WinrtObject as WincomObject } from "./windows.js";
export type { AnyType, ArrayType, Cell, EntryDefinition, FunctionOptions, Input, InType, Method, OutType, StructType, Thread, ThreadOption, Value, VariantInput, VariantValue } from "./windows.js";

/**
 * An interface by its identifier. `extends` is another one, whose methods its objects have too; without it, it extends IUnknown. `name` is
 * for messages.
 */
export function find<const C extends string, P extends string = never>(iid: C, options?: { readonly name?: string; readonly extends?: AnyInterface<P> | "IUnknown" }): WincomInterface<C | P, C>;
/** @internal */
export function find(...args: Nobody): never;
export function find(iid: string, options: { readonly name?: string; readonly extends?: AnyInterface | "IUnknown" } = {}): unknown {
  const { name = iid, extends: parent } = options;
  return new WincomInterface(iid, name, parent === "IUnknown" ? undefined : parent);
}

export interface CreateOptions extends ThreadOption {
  /** Where the object may live: in this process, in another one, or as it comes (`CLSCTX_ALL`), which is so without this. */
  readonly context?: "inproc" | "local" | "all";
}
/** A new object of the class with this identifier (`CoCreateInstance`). */
export function create<C extends string, const D extends CreateOptions = {}>(clsid: string, as: AnyInterface<C>, options?: D): Returned<D, WinrtObject<C | "IUnknown">>;
/** @internal */
export function create(...args: Nobody): never;
export function create(clsid: string, as: AnyInterface, options: CreateOptions = {}): unknown {
  const { context = "all", thread } = options, where = context === "inproc" ? 1 : context === "local" ? 4 : 23, of = WincomInterface.nativeOf(as), label = (as as WincomInterface<string>).label;
  const made = (values: ComValues): WinrtObject => {
    if (values.failed()) throw thrown(values, true);
    return new WinrtObject(values.object(), label);
  };
  if (thread !== undefined) return open(async () => made(await NativeObject.createElsewhere(clsid, where, of, thread === "main")));
  const values = new ComValues();
  return inside(() => { NativeObject.create(clsid, where, of, values, receive); }, () => made(values));
}

/** A value with its type, for a VARIANT or a PROPVARIANT. Strings, booleans, objects and null need none. */
export function variant<const T extends string>(type: T, value: Input<T>): Variant;
/** @internal */
export function variant(...args: Nobody): never;
export function variant(type: string, value: unknown): unknown { return new Variant(type, value); }
