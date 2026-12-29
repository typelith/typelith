import LithFormal.AbiSpec

namespace LithFormal.Abi

private def quote (s : String) : String := "\"" ++ s ++ "\""
private def lines (xs : List String) : String := String.intercalate "\n" xs ++ "\n"
private def upper (s : String) : String := s.toUpper
private def snake (s : String) : String :=
  String.mk ((s.toList.foldl (fun (acc : List Char) c =>
    acc ++ (if c.isUpper && !acc.isEmpty then ['_', c] else [c.toUpper])) []) )
private def ll (l : Layout) : String := "{ " ++ String.intercalate ", " (l.fields.map (·.llvm)) ++ " }"

private def rustConstant (c : Constant) : String :=
  let n := toString c.value
  let value := if c.rustType == "u8" || c.rustType == "u32" || c.rustType == "u64" || c.rustType == "usize" then n else c.rustType ++ "(" ++ n ++ ")"
  s!"pub const {c.name}: {c.rustType} = {value};"

private def rustChecks (l : Layout) : String :=
  "const _: () = {\n" ++
  s!"    assert!(core::mem::size_of::<{l.rustInstance}>() == {l.size});\n" ++
  s!"    assert!(core::mem::align_of::<{l.rustInstance}>() == {l.alignment});\n" ++
  lines ((l.fields.zip l.offsets).map fun (f, off) =>
    s!"    assert!(core::mem::offset_of!({l.rustInstance}, {f.name}) == {off});") ++ "};\n"

private def byWidth (wide narrow : String) : String :=
  if wide == narrow then wide else
    "#[cfg(target_pointer_width = \"64\")]\n" ++ wide ++
    "\n#[cfg(target_pointer_width = \"32\")]\n" ++ narrow

private def rustLayout (l : Layout) : String :=
  (if l.name == "Isolate" then
    "/// The globals example below uses 64-bit slots. For either ABI use `size_of::<Slot>() * i` bytes.\n"
   else "") ++
  l.documentation ++ "#[repr(C)]\n" ++ l.derives ++ "pub struct " ++ l.declaration ++ " {\n" ++
  lines (l.fields.map fun f => "    " ++ (if f.name.startsWith "_" then "" else "pub ") ++ f.name ++ ": " ++ f.rustType ++ ",") ++ "}\n" ++
  byWidth (rustChecks l) (rustChecks l.arm32)

private def rustRow (l : Layout) : String :=
  let fields := (l.fields.zip l.offsets).map fun (f, off) => "(" ++ quote f.name ++ s!", {off})"
  "    (" ++ quote l.name ++ s!", {l.size}, {l.alignment}, &[" ++ String.intercalate ", " fields ++ s!"], {l.dst}),"

private def rustEnum (name : String) (values : List (String × Nat)) : String :=
  if name == "SlotKind" then
    "#[allow(non_upper_case_globals)]\nimpl SlotKind {\n" ++
    lines (values.map fun (k, v) => s!"    pub const {k}: Self = Self({v});") ++ "}\n"
  else "#[repr(u32)]\n#[derive(Clone, Copy, Debug, PartialEq, Eq)]\npub enum " ++ name ++ " {\n" ++
    lines (values.map fun (k, v) => s!"    {k} = {v},") ++ "}\n"

private def boundaryTable : String :=
  "export const ABI_BOUNDARY_V1: readonly (readonly string[])[] = [\n" ++
  lines (boundaryRows.map fun row => "  [" ++ String.intercalate ", " (row.map quote) ++ "],") ++ "];\n"

-- Only the cross-build host needs a model of pointer-sized Rust wrappers.
-- The target reflects these wrappers independently with size_of/offset_of.
private def wrapper32 (name fallback : String) : String :=
  let row := fun (size : Nat) (fields : List (String × Nat)) =>
    let fs := fields.map fun (k, off) => "(" ++ quote k ++ s!", {off})"
    "    (" ++ quote name ++ s!", {size}, 4, &[" ++ String.intercalate ", " fs ++ "], false),"
  let variant := fun size names => row size (("tag", 0) :: (names : List String).map (·, 4))
  match name with
  | "Value" | "Immediate" | "DetachedHandle" => row 4 [("0", 0)]
  | "Slot" => row 4 (["value", "number", "boolean", "int32", "bits"].map (·, 0))
  | "ObjectPtr" => row 4 [("0", 0), ("1", 4)]
  | "ArrayVariant" => variant 8 ["Value", "Number"]
  | "StringVariant" => variant 12 ["Ascii", "Utf16", "Utf8"]
  | "BytesSource" => variant (4 + ExternalBytes.arm32.size) ["Owned.capacity", "External", "Shared"]
  | "Payload" => variant (4 + ExternalBytes.arm32.size) ["Immediate", "Bytes", "Detached"]
  | _ => fallback

private def registry (model : Bool) : String :=
  "pub const " ++ (if model then "ARM32_LAYOUTS" else "ABI_LAYOUTS") ++ ": LayoutRows = &[\n" ++
  lines (reflectionOrder.map fun name =>
    let ls := layouts ++ [{ ArrayObject with name := "ArrayObject<Value>" }, { ArrayObject with name := "ArrayObject<JsFloat>", rustInstance := "ArrayObject<JsFloat>" }]
    match ls.find? (fun l => l.name == name) with
    | some l =>
      if model then rustRow l.arm32 else
        "    layout!(" ++ quote name ++ ", " ++ l.rustInstance ++ s!", {l.dst}, " ++
          String.intercalate ", " (l.fields.map (·.name)) ++ "),"
    | none =>
      let row := (reflectionRows.find? (fun r => r.1 == name)).get!.2
      if model then wrapper32 name row else row) ++ "];\n"

def renderRust : String :=
  "// Generated from LithFormal/AbiSpec.lean; edit the specification.\n" ++
  byWidth s!"pub type JsFloat = {jsFloat false};" s!"pub type JsFloat = {jsFloat true};" ++ "\n" ++
  lines (constants.map fun c => byWidth (rustConstant c) (rustConstant c.arm32)) ++
  lines ((offsets.zip (offsetsFor Layout.arm32 4)).map fun ((n, v), (_, w)) =>
    byWidth s!"pub const {n}: u32 = {v};" s!"pub const {n}: u32 = {w};") ++
  String.intercalate "\n" (enumEncodings.map fun (n, vs) => rustEnum n vs) ++
  String.intercalate "\n" (layouts.map rustLayout) ++ reflectionSupport ++
  "pub type LayoutRows = &'static [(&'static str, usize, usize, &'static [(&'static str, usize)], bool)];\n" ++
  registry false ++ "#[cfg(target_pointer_width = \"64\")]\n" ++ registry true

/-- The field indices the TypeScript side reads (tsc rejects a use of any other). -/
private def tsFields : List String := ["STRING_HEADER_HASH", "ASCII_STRING_BYTES", "UTF16_STRING_UNITS", "BYTES_OBJECT_SOURCE",
  "ARRAY_OBJECT_CAPACITY", "MEMBER_INFO_VALUE", "MEMBER_INFO_GETTER", "MEMBER_INFO_SETTER", "FUNCTION_INFO_LENGTH",
  "TYPE_INFO_KIND", "TYPE_INFO_FLAGS", "TYPE_INFO_PREORDER", "TYPE_INFO_NATIVE_NAME"]

def renderTs : String :=
  "// Generated from LithFormal/AbiSpec.lean; edit the specification.\n" ++
  boundaryTable ++
  "export const JS_FLOAT = { 32: " ++ quote (jsFloat true) ++ ", 64: " ++ quote (jsFloat false) ++ " } as const;\n" ++
  lines (constants.map fun c => if c.wide then s!"export const {c.name}: bigint = {c.value}n;"
    else s!"export const {c.name} = {c.value};") ++
  lines (offsets.map fun (n, v) => s!"export const {n} = {v};") ++
  lines (enumEncodings.flatMap fun (name, vs) => vs.map fun (n, v) =>
    s!"export const {snake name}_{upper n} = {v};") ++
  lines (layouts.flatMap fun l =>
    ["export const LL_" ++ snake l.name ++ " = " ++ quote (ll l) ++ ";"] ++
    (l.fields.zipIdx).filterMap fun (f, i) =>
      let name := snake l.name ++ "_" ++ upper f.name
      if tsFields.contains name then some s!"export const {name}_FIELD = {i};" else none) ++
  "export const ABI32 = {\n" ++
  lines ((constants.filter (·.rustType == "Value")).map fun c => s!"  {c.name}: {c.arm32.value},") ++
  lines ((offsetsFor Layout.arm32 4).map fun (n, v) => s!"  {n}: {v},") ++
  lines (layouts.map fun l => "  LL_" ++ snake l.name ++ ": " ++ quote (ll l.arm32) ++ ",") ++
  "} as const;\n" ++
  "export const STD_BRAND_GROUPS: readonly (readonly [number, readonly string[]])[] = [\n" ++
  lines (stdBrands.zipIdx.map fun (b, i) =>
    s!"  [{i + 1}, [" ++ String.intercalate ", " (b.classes.map quote) ++ "]],") ++ "];\n" ++
  "export const INT64_MIN: bigint = -(1n << 63n);\n"

end LithFormal.Abi
