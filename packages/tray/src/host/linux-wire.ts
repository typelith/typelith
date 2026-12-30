// The Bincode-LE of what a StatusNotifierItem / dbusmenu service answers, by hand: the exporter hands a method's result back
// as the Bincode of its declared out-signature (packages/bindgen-dbus/src/export.ts), and the recursive dbusmenu layout `(ia{sv}av)`
// has no generated writer. `v` is the `DBusValue` enum (u32 case index + fields: crates/lith-dbus src/bincode.rs
// VARIANT_CASES): a typed `a{sv}` value or `av` element is the case of its content, and inside a DBusValue (the layout
// children) a dict of value signature `v` holds each value as the `variant` case (16) wrapping its content.
import { Out, skipValue, type Cursor } from "@typelith/bindgen-dbus";
export { skipValue };

const BOOL = 0, INT32 = 4, UINT32 = 5, STRING = 9, ARRAY = 13, DICT = 14, STRUCT = 15, VARIANT = 16;

/** A property of a dbusmenu item: its name and the writer of its `DBusValue`. */
export interface MenuProp {
  readonly name: string;
  readonly write: (o: Out) => void;
}

export const text = (v: string): ((o: Out) => void) => (o) => { o.u32(STRING); o.str(v); };
export const flag = (v: boolean): ((o: Out) => void) => (o) => { o.u32(BOOL); o.bool(v); };
export const int32 = (v: number): ((o: Out) => void) => (o) => { o.u32(INT32); o.i32(v); };
export const uint32 = (v: number): ((o: Out) => void) => (o) => { o.u32(UINT32); o.u32(v); };

/** `a{sv}` as a typed argument: count, then name and the DBusValue of each. */
export function writeProps(o: Out, props: readonly MenuProp[]): void {
  o.u64(BigInt(props.length));
  for (const p of props) {
    o.str(p.name);
    p.write(o);
  }
}

/** `a{sv}` inside a DBusValue (case 14, key signature "s", value signature "v"). */
function writePropsValue(o: Out, props: readonly MenuProp[]): void {
  o.u32(DICT);
  o.str("s");
  o.str("v");
  o.u64(BigInt(props.length));
  for (const p of props) {
    text(p.name)(o);
    o.u32(VARIANT);
    o.u8(1);
    p.write(o);
  }
}

/** A leaf `(ia{sv}av)` as a DBusValue struct (case 15, three fields): no children. */
export function writeLeaf(o: Out, id: number, props: readonly MenuProp[]): void {
  o.u32(STRUCT);
  o.u64(3n);
  int32(id)(o);
  writePropsValue(o, props);
  o.u32(ARRAY);
  o.str("v");
  o.u64(0n);
}
