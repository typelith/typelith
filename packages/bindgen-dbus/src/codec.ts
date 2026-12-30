// Generated from the D-Bus declaration IR.
import * as $b from "@typelith/bindgen-runtime/bincode-le";
export type DBusValue =
  | { readonly kind: "bool"; readonly value: boolean }
  | { readonly kind: "byte"; readonly value: number }
  | { readonly kind: "int16"; readonly value: number }
  | { readonly kind: "uint16"; readonly value: number }
  | { readonly kind: "int32"; readonly value: number }
  | { readonly kind: "uint32"; readonly value: number }
  | { readonly kind: "int64"; readonly value: bigint }
  | { readonly kind: "uint64"; readonly value: bigint }
  | { readonly kind: "double"; readonly value: number }
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "objectPath"; readonly value: string }
  | { readonly kind: "signature"; readonly value: string }
  | { readonly kind: "bytes"; readonly value: Uint8Array }
  | { readonly kind: "array"; readonly signature: string; readonly items: ReadonlyArray<DBusValue> }
  | { readonly kind: "dict"; readonly keySignature: string; readonly valueSignature: string; readonly entries: ReadonlyArray<DBusEntry> }
  | { readonly kind: "struct"; readonly fields: ReadonlyArray<DBusValue> }
  | { readonly kind: "variant"; readonly value: DBusValue | undefined }
  | { readonly kind: "fd"; readonly value: number };
function $write_DBusValue($w: $b.Writer, $v: DBusValue): void {
  switch ($v.kind) {
    case "bool": $b.writeTag($w, 0); $b.writeBool($w, $v.value); return;
    case "byte": $b.writeTag($w, 1); $b.writeU8($w, $v.value); return;
    case "int16": $b.writeTag($w, 2); $b.writeI16($w, $v.value); return;
    case "uint16": $b.writeTag($w, 3); $b.writeU16($w, $v.value); return;
    case "int32": $b.writeTag($w, 4); $b.writeI32($w, $v.value); return;
    case "uint32": $b.writeTag($w, 5); $b.writeU32($w, $v.value); return;
    case "int64": $b.writeTag($w, 6); $b.writeI64($w, $v.value); return;
    case "uint64": $b.writeTag($w, 7); $b.writeU64($w, $v.value); return;
    case "double": $b.writeTag($w, 8); $b.writeF64($w, $v.value); return;
    case "string": $b.writeTag($w, 9); $b.writeStr($w, $v.value); return;
    case "objectPath": $b.writeTag($w, 10); $b.writeStr($w, $v.value); return;
    case "signature": $b.writeTag($w, 11); $b.writeStr($w, $v.value); return;
    case "bytes": $b.writeTag($w, 12); $b.writeBytes($w, $v.value); return;
    case "array": $b.writeTag($w, 13); $b.writeStr($w, $v.signature); $b.writeArr($w, $v.items, $write_DBusValue); return;
    case "dict": $b.writeTag($w, 14); $b.writeStr($w, $v.keySignature); $b.writeStr($w, $v.valueSignature); $b.writeArr($w, $v.entries, $write_DBusEntry); return;
    case "struct": $b.writeTag($w, 15); $b.writeArr($w, $v.fields, $write_DBusValue); return;
    case "variant": $b.writeTag($w, 16); $b.writeOpt($w, $v.value, $write_DBusValue); return;
    case "fd": $b.writeTag($w, 17); $b.writeU32($w, $v.value); return;
  }
}
function $read_DBusValue($r: $b.Reader): DBusValue {
  const $tag = $b.readTag($r);
  switch ($tag) {
    case 0: return { kind: "bool", value: $b.readBool($r) };
    case 1: return { kind: "byte", value: $b.readU8($r) };
    case 2: return { kind: "int16", value: $b.readI16($r) };
    case 3: return { kind: "uint16", value: $b.readU16($r) };
    case 4: return { kind: "int32", value: $b.readI32($r) };
    case 5: return { kind: "uint32", value: $b.readU32($r) };
    case 6: return { kind: "int64", value: $b.readI64($r) };
    case 7: return { kind: "uint64", value: $b.readU64($r) };
    case 8: return { kind: "double", value: $b.readF64($r) };
    case 9: return { kind: "string", value: $b.readStr($r) };
    case 10: return { kind: "objectPath", value: $b.readStr($r) };
    case 11: return { kind: "signature", value: $b.readStr($r) };
    case 12: return { kind: "bytes", value: $b.readBytes($r) };
    case 13: return { kind: "array", signature: $b.readStr($r), items: $b.readArr($r, 5, $read_DBusValue) };
    case 14: return { kind: "dict", keySignature: $b.readStr($r), valueSignature: $b.readStr($r), entries: $b.readArr($r, 10, $read_DBusEntry) };
    case 15: return { kind: "struct", fields: $b.readArr($r, 5, $read_DBusValue) };
    case 16: return { kind: "variant", value: $b.readOpt($r, $read_DBusValue) };
    case 17: return { kind: "fd", value: $b.readU32($r) };
  }
  throw new RangeError("bincode: invalid DBusValue tag " + $tag);
}
export interface DBusEntry { readonly key: DBusValue; readonly value: DBusValue }
function $write_DBusEntry($w: $b.Writer, $v: DBusEntry): void { $write_DBusValue($w, $v.key); $write_DBusValue($w, $v.value); }
function $read_DBusEntry($r: $b.Reader): DBusEntry {
  return { key: $read_DBusValue($r), value: $read_DBusValue($r) };
}
export { $write_DBusValue, $read_DBusValue, $write_DBusEntry, $read_DBusEntry };
