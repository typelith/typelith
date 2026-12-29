// A tiny ECMA-335 metadata writer for the `lith bindgen winmd` tests: builds a `.winmd` (a PE32 image whose
// CLI header points at a metadata root with #~ / #Strings / #Blob / #GUID) from a plain description of WinRT types, the
// way the Windows SDK's metadata compiler lays them out (TypeRefs to mscorlib for System.*, attribute constructors as
// MemberRefs, generic instantiations inline in signatures or as TypeSpecs, enum literals with Constant rows). Not a
// general writer: only what the WinRT reader reads. Deterministic: the same description gives the same bytes.
//
// Types in signatures: "bool" "char16" "u8" "i16" "u16" "i32" "u32" "i64" "u64" "f32" "f64" "string" "object" "void",
// "nint" "nuint", { var: n }, { sz: T }, { byref: T }, { ptr: T } (T may be "void"), { array: T, rank, sizes }, "Full.Name" (a class / interface /
// delegate), { val: "Full.Name" } (an enum / struct), { gen: "Full.Name`n", args: [T…] }.
// A type with `win32: true` is laid out as Windows.Win32.winmd does: no WindowsRuntime flag, its [Guid] the
// Windows.Win32.Foundation.Metadata one; kind "coclass" is a CLSID (a class with a [Guid] and no members).

const PRIM = { bool: 0x02, char16: 0x03, i8: 0x04, u8: 0x05, i16: 0x06, u16: 0x07, i32: 0x08, u32: 0x09, i64: 0x0a, u64: 0x0b, f32: 0x0c, f64: 0x0d, string: 0x0e, object: 0x1c, nint: 0x18, nuint: 0x19 };
const MD_ABSTRACT_IFACE = 0x05c6; // Public | Virtual | HideBySig | NewSlot | Abstract
const MD_SPECIAL = 0x0800;

class Heap {
  constructor(first) { this.bytes = [...first]; this.map = new Map(); }
}

function compressed(n) {
  if (n < 0x80) return [n];
  if (n < 0x4000) return [0x80 | (n >> 8), n & 0xff];
  return [0xc0 | (n >>> 24), (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}
const u16 = (n) => [n & 0xff, (n >> 8) & 0xff];
const u32 = (n) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];

/**
 * desc: { module, wide?: boolean, types: [{ kind: "interface" | "class" | "coclass" | "enum" | "struct" | "delegate" | "attribute",
 *   ns, name, win32?: true, generics?: [names], guid?: "{…}", attrs?: [attr], interfaces?: [{ type, default?: true }], flags?: true (enum),
 *   underlying?: "i32" | "u32", members?: [[name, value]] (enum), fields?: [[name, type, offset?]] (struct),
 *   explicit?: true, pack?: number, size?: number (struct: LayoutKind.Explicit, ClassLayout),
 *   methods?: [{ name, params?: [[name, type, dir?, [attr…]?]], ret?: type, special?: true, attrs?: [attr] }] }] }
 *   dir: "in" (default) | "out" | "opt" | "out opt" | "in out" (Param flags In / Out / Optional)
 *   literals?: [[name, "string" | "f32" | "f64", value]] (static constant fields)
 * attr: ["Guid", "{…}"] | ["Activatable", version] | ["Activatable", "Full.Factory", version] | ["Static", "Full.Statics", version]
 *   | ["Default"] | ["Threading", 1 | 2 | 3] | ["Flags"] | ["Overload", "Name"] | ["ExclusiveTo", "Full.Class"]
 *   | Win32Metadata: ["NativeTypedef"] | ["ComOutPtr"] | ["Const"] | ["NativeArrayInfo", countParamIndex]
 *   | ["SupportedOSPlatform", "windows6.0.6000"] | ["SupportedArchitecture", flags]
 */
export function writeWinmd(desc) {
  const strings = new Heap([0]);
  const blobs = new Heap([0]);
  const guids = [];
  const str = (s) => {
    if (s === "") return 0;
    if (strings.map.has(s)) return strings.map.get(s);
    const at = strings.bytes.length;
    strings.bytes.push(...new TextEncoder().encode(s), 0);
    strings.map.set(s, at);
    return at;
  };
  const blob = (bytes) => {
    const k = bytes.join(",");
    if (blobs.map.has(k)) return blobs.map.get(k);
    const at = blobs.bytes.length;
    blobs.bytes.push(...compressed(bytes.length), ...bytes);
    blobs.map.set(k, at);
    return at;
  };

  // rows
  const asmRefs = [["mscorlib", [4, 0, 0, 0]], ["Windows.Foundation.FoundationContract", [255, 255, 255, 255]]];
  const typeRefs = []; // [scope asmref index (1-based), ns, name]
  const typeRefIndex = new Map();
  const defIndex = new Map(desc.types.map((t, i) => [`${t.ns}.${t.name}`, i + 2]));
  const typeRef = (full) => {
    if (typeRefIndex.has(full)) return typeRefIndex.get(full);
    const dot = full.lastIndexOf(".");
    typeRefs.push([full.startsWith("System.") ? 1 : 2, full.slice(0, dot), full.slice(dot + 1)]);
    typeRefIndex.set(full, typeRefs.length);
    return typeRefs.length;
  };
  /** TypeDefOrRef coded index (tag 0 def, 1 ref, 2 spec) and the signature encoding. */
  const tdor = (full) => defIndex.has(full) ? { table: 0, row: defIndex.get(full) } : { table: 1, row: typeRef(full) };
  const encTdor = (full) => { const t = tdor(full); return compressed((t.row << 2) | t.table); };
  const sig = (t) => {
    if (typeof t === "string" && PRIM[t] !== undefined) return [PRIM[t]];
    if (typeof t === "string") return [0x12, ...encTdor(t)];
    if (t.var !== undefined) return [0x13, ...compressed(t.var)];
    if (t.sz !== undefined) return [0x1d, ...sig(t.sz)];
    if (t.byref !== undefined) return [0x10, ...sig(t.byref)];
    if (t.ptr !== undefined) return [0x0f, ...(t.ptr === "void" ? [0x01] : sig(t.ptr))];
    if (t.array !== undefined) return [0x14, ...sig(t.array), t.rank, t.sizes.length, ...t.sizes.flatMap(compressed), 0];
    if (t.val !== undefined) return [0x11, ...encTdor(t.val)];
    if (t.gen !== undefined) return [0x15, t.value ? 0x11 : 0x12, ...encTdor(t.gen), ...compressed(t.args.length), ...t.args.flatMap(sig)];
    throw new Error(`writer: bad type ${JSON.stringify(t)}`);
  };
  const methodSig = (params, ret, hasThis) => [hasThis ? 0x20 : 0x00, ...compressed(params.length), ...(ret === undefined || ret === "void" ? [0x01] : sig(ret)), ...params.flatMap((p) => sig(p))];

  const typeSpecs = [];
  const typeSpec = (t) => { typeSpecs.push(blob(sig(t))); return typeSpecs.length; };

  const fields = []; // [flags, name, sig]
  const modules = [], imports = [];
  const methods = []; // [flags, name, sig, paramStart]
  const params = []; // [flags, seq, name]
  const impls = []; // [class, coded TypeDefOrRef]
  const memberRefs = []; // [coded MemberRefParent, name, sig]
  const memberRefIndex = new Map();
  const constants = []; // [type, coded HasConstant, blob]
  const cattrs = []; // [coded HasCustomAttribute, coded CustomAttributeType, blob]
  const classLayouts = []; // [pack, size, TypeDef]
  const fieldLayouts = []; // [offset, field]
  const generics = []; // [number, flags, coded TypeOrMethodDef, name]
  const typeRows = []; // [flags, name, ns, extends coded, fieldStart, methodStart]

  // attribute constructors
  const META = "Windows.Foundation.Metadata.";
  const W32 = "Windows.Win32.Foundation.Metadata.";
  const ctorRef = (attrType, ps) => {
    const k = `${attrType}(${JSON.stringify(ps)})`;
    if (memberRefIndex.has(k)) return memberRefIndex.get(k);
    const t = tdor(attrType);
    // MemberRefParent: 0 TypeDef, 1 TypeRef
    memberRefs.push([(t.row << 3) | (t.table === 0 ? 0 : 1), str(".ctor"), blob(methodSig(ps, "void", true))]);
    memberRefIndex.set(k, { table: 3, row: memberRefs.length }); // CustomAttributeType tag 3 = MemberRef
    return memberRefIndex.get(k);
  };
  const serString = (s) => { const b = [...new TextEncoder().encode(s)]; return [...compressed(b.length), ...b]; };
  /** HasCustomAttribute tags: 0 MethodDef, 3 TypeDef, 4 Param, 5 InterfaceImpl. */
  const attribute = (parentTag, parentRow, a, win32) => {
    const [kind, ...args] = a;
    let ctor, value, named = [0, 0];
    if (kind === "Guid") {
      const h = args[0].replace(/[{}-]/g, "");
      const b = [...Array(16)].map((_, i) => parseInt(h.slice(i * 2, i * 2 + 2), 16));
      ctor = ctorRef((win32 ? W32 : META) + "GuidAttribute", ["u32", "u16", "u16", "u8", "u8", "u8", "u8", "u8", "u8", "u8", "u8"]);
      value = [...u32((b[0] << 24 | b[1] << 16 | b[2] << 8 | b[3]) >>> 0), ...u16(b[4] << 8 | b[5]), ...u16(b[6] << 8 | b[7]), ...b.slice(8)];
    } else if (kind === "Activatable" && typeof args[0] === "number") {
      ctor = ctorRef(META + "ActivatableAttribute", ["u32"]);
      value = u32(args[0]);
    } else if (kind === "Activatable" || kind === "Static") {
      ctor = ctorRef(META + kind + "Attribute", ["System.Type", "u32"]);
      value = [...serString(args[0]), ...u32(args[1])];
    } else if (kind === "Default") {
      ctor = ctorRef(META + "DefaultAttribute", []);
      value = [];
    } else if (kind === "Threading") {
      ctor = ctorRef(META + "ThreadingAttribute", [{ val: META + "ThreadingModel" }]);
      value = u32(args[0]);
    } else if (kind === "Flags") {
      ctor = ctorRef("System.FlagsAttribute", []);
      value = [];
    } else if (kind === "ExclusiveTo") {
      ctor = ctorRef(META + "ExclusiveToAttribute", ["System.Type"]);
      value = serString(args[0]);
    } else if (kind === "NativeTypedef" || kind === "ComOutPtr" || kind === "Const") {
      ctor = ctorRef(W32 + kind + "Attribute", []);
      value = [];
    } else if (kind === "NativeArrayInfo") {
      // a named property, as the Win32Metadata emitter writes it: PROPERTY (0x54), I2, "CountParamIndex", the value
      ctor = ctorRef(W32 + "NativeArrayInfoAttribute", []);
      value = [];
      named = [...u16(1), 0x54, 0x06, ...serString("CountParamIndex"), ...u16(args[0])];
    } else if (kind === "SupportedOSPlatform") {
      ctor = ctorRef("System.Runtime.Versioning.SupportedOSPlatformAttribute", ["string"]);
      value = serString(args[0]);
    } else if (kind === "SupportedArchitecture") {
      ctor = ctorRef(W32 + "SupportedArchitectureAttribute", ["i32"]);
      value = u32(args[0]);
    } else if (kind === "Overload") {
      // defined in this file (a MethodDef constructor, as in the SDK's union metadata)
      ctor = { table: 2, row: overloadCtor };
      value = serString(args[0]);
    } else throw new Error(`writer: unknown attribute ${kind}`);
    cattrs.push([(parentRow << 5) | parentTag, (ctor.row << 3) | ctor.table, blob([1, 0, ...value, ...named])]);
  };

  // the Overload attribute type is the last TypeDef; its .ctor the last MethodDef (set once every row is placed)
  let overloadCtor = 0;
  const all = [...desc.types, { kind: "attribute", ns: "Windows.Foundation.Metadata", name: "OverloadAttribute",
    methods: [{ name: ".ctor", params: [["method", "string"]], ctor: true }] }];
  defIndex.set("Windows.Foundation.Metadata.OverloadAttribute", all.length + 1);

  typeRows.push([0, str("<Module>"), 0, 0, 1, 1]);
  const pending = [];
  all.forEach((t, i) => {
    const row = i + 2;
    const base = { interface: undefined, class: "System.Object", coclass: "System.Object", enum: "System.Enum", struct: "System.ValueType", delegate: "System.MulticastDelegate", attribute: "System.Attribute" }[t.kind];
    const flags = { interface: 0x40a1, class: 0x4101, coclass: 0x4101, enum: 0x4101, struct: 0x4109, delegate: 0x4101, attribute: 0x0101 }[t.kind] & (t.win32 ? ~0x4000 : ~0);
    const ext = base === undefined ? 0 : (() => { const x = tdor(base); return (x.row << 2) | x.table; })();
    typeRows.push([t.explicit ? (flags & ~0x18) | 0x10 : flags, str(t.name), str(t.ns), ext, fields.length + 1, methods.length + 1]);
    (t.generics ?? []).forEach((g, n) => generics.push([n, 0, (row << 1) | 0, str(g)]));
    if (t.kind === "enum") {
      const u = t.underlying ?? (t.flags ? "u32" : "i32");
      fields.push([0x0601, str("value__"), blob([0x06, PRIM[u]])]);
      for (const [n, v] of t.members) {
        fields.push([0x8051, str(n), blob([0x06, ...sig({ val: `${t.ns}.${t.name}` })])]);
        constants.push([PRIM[u], (fields.length << 2) | 0, blob(u32(v))]);
      }
    }
    if (t.kind === "struct") for (const [n, ft, offset] of t.fields) {
      fields.push([0x0001, str(n), blob([0x06, ...sig(ft)])]);
      if (offset !== undefined) fieldLayouts.push([offset, fields.length]);
    }
    for (const [n, type, v] of t.literals ?? []) {
      fields.push([0x8051, str(n), blob([0x06, PRIM[type]])]);
      const bytes = type === "string" ? [...v].flatMap((c) => u16(c.charCodeAt(0))) : [...new Uint8Array(new (type === "f32" ? Float32Array : Float64Array)([v]).buffer)];
      constants.push([PRIM[type], (fields.length << 2) | 0, blob(bytes)]);
    }
    if (t.pack || t.size) classLayouts.push([t.pack ?? 0, t.size ?? 0, row]);
    if (t.kind === "delegate") {
      methods.push([0x1886, str(".ctor"), blob(methodSig(["object", "u64"], "void", true)), params.length + 1]);
      params.push([0, 1, str("object")], [0, 2, str("method")]);
    }
    for (const m of t.methods ?? []) {
      const ps = m.params ?? [];
      const mflags = m.dll ? 0x2016 : m.ctor ? 0x1886 : t.kind === "delegate" ? 0x01c6 : MD_ABSTRACT_IFACE | (m.special ? MD_SPECIAL : 0);
      methods.push([mflags, str(m.ctor ? ".ctor" : m.name), blob(methodSig(ps.map((p) => p[1]), m.ret, !m.dll)), params.length + 1]);
      if (m.dll) {
        modules.push([str(m.dll)]);
        imports.push([0x0101, methods.length * 2 + 1, str(m.entry ?? m.name), modules.length]);
      }
      ps.forEach(([n, , dir = "in", pattrs = []], k) => {
        const d = dir.split(" ");
        params.push([(d.includes("out") ? 2 : 1) | (d.includes("in") ? 1 : 0) | (d.includes("opt") ? 0x10 : 0), k + 1, str(n)]);
        for (const a of pattrs) pending.push([4, params.length, a, t.win32]);
      });
      for (const a of m.attrs ?? []) pending.push([0, methods.length, a, t.win32]);
    }
    for (const iface of t.interfaces ?? []) {
      const type = iface.type;
      const coded = typeof type === "string" ? (() => { const x = tdor(type); return (x.row << 2) | x.table; })() : (typeSpec(type) << 2) | 2;
      impls.push([row, coded, iface.default === true]);
    }
    if (t.guid !== undefined) pending.push([3, row, ["Guid", t.guid], t.win32]);
    for (const a of t.attrs ?? []) pending.push([3, row, a, t.win32]);
  });
  overloadCtor = methods.length;
  impls.sort((a, b) => a[0] - b[0]);
  impls.forEach((x, i) => { if (x[2]) pending.push([5, i + 1, ["Default"]]); });
  for (const [tag, row, a, win32] of pending) attribute(tag, row, a, win32);
  cattrs.sort((a, b) => a[0] - b[0]);
  constants.sort((a, b) => a[1] - b[1]);
  generics.sort((a, b) => a[2] - b[2] || a[0] - b[0]);

  // #GUID: the module's MVID
  guids.push(...[...Array(16)].map((_, i) => (i * 37 + desc.module.length) & 0xff));
  const moduleRow = [0, str(desc.module), 1, 0, 0];
  const assemblyRow = [0x8004, 1, 0, 0, 0, 0x200, 0, str(desc.module.replace(/\.winmd$/, "")), 0];
  const asmRefRows = asmRefs.map(([n, v]) => [v[0], v[1], v[2], v[3], 0, 0, str(n), 0, 0]);

  // tables: [table number, column widths kind, rows]
  const H = desc.wide ? 4 : 2; // heap index width (HeapSizes 0x07 when wide)
  const T = 2; // every table here is small
  const tables = [
    [0x00, [2, H, H, H, H], [moduleRow]],
    [0x01, [T, H, H], typeRefs.map(([s, ns, n]) => [(s << 2) | 2, str(n), str(ns)])],
    [0x02, [4, H, H, T, T, T], typeRows],
    [0x04, [2, H, H], fields],
    [0x06, [4, 2, 2, H, H, T], methods.map(([f, n, s, p]) => [0, 0, f, n, s, p])],
    [0x08, [2, 2, H], params],
    [0x09, [T, T], impls.map(([c, i]) => [c, i])],
    [0x0a, [T, H, H], memberRefs],
    [0x0b, [2, T, H], constants],
    [0x0c, [T, T, H], cattrs],
    // only when used: an empty table's presence bit would change the other fixtures' bytes
    ...(classLayouts.length ? [[0x0f, [2, 4, T], classLayouts]] : []),
    ...(fieldLayouts.length ? [[0x10, [4, T], fieldLayouts]] : []),
    [0x1a, [H], modules],
    [0x1b, [H], typeSpecs.map((b) => [b])],
    [0x1c, [2, T, H, T], imports],
    [0x20, [4, 2, 2, 2, 2, 4, H, H, H], [assemblyRow]],
    [0x23, [2, 2, 2, 2, 4, H, H, H, H], asmRefRows],
    [0x2a, [2, 2, T, H], generics],
  ];
  const tbl = [0, 0, 0, 0, 2, 0, desc.wide ? 0x07 : 0, 1];
  let valid = 0n;
  for (const [n] of tables) valid |= 1n << BigInt(n);
  for (let i = 0; i < 8; i++) tbl.push(Number((valid >> BigInt(i * 8)) & 0xffn));
  for (let i = 0; i < 8; i++) tbl.push(0);
  for (const [, , rows] of tables) tbl.push(...u32(rows.length));
  for (const [, ws, rows] of tables) for (const r of rows) r.forEach((v, i) => tbl.push(...(ws[i] === 2 ? u16(v) : u32(v))));

  const pad4 = (a) => { while (a.length % 4 !== 0) a.push(0); return a; };
  const streamList = [["#~", pad4(tbl)], ["#Strings", pad4([...strings.bytes])], ["#Blob", pad4([...blobs.bytes])], ["#GUID", guids]];
  const version = pad4([...new TextEncoder().encode("WindowsRuntime 1.4"), 0]);
  let headerLen = 16 + version.length + 4;
  for (const [n] of streamList) headerLen += 8 + ((n.length + 4) & ~3);
  const root = [...u32(0x424a5342), ...u16(1), ...u16(1), ...u32(0), ...u32(version.length), ...version, ...u16(0), ...u16(streamList.length)];
  let off = headerLen;
  for (const [n, b] of streamList) {
    root.push(...u32(off), ...u32(b.length), ...pad4([...new TextEncoder().encode(n), 0]));
    off += b.length;
  }
  for (const [, b] of streamList) root.push(...b);

  // PE32 image: headers in the first 0x200 bytes, one .text section at RVA 0x2000 holding the CLI header + metadata
  const text = [...u32(72), ...u16(2), ...u16(5), ...u32(0x2000 + 72), ...u32(root.length), ...u32(1), ...Array(72 - 20).fill(0), ...root];
  const file = new Uint8Array(0x200 + ((text.length + 0x1ff) & ~0x1ff));
  const put = (at, bytes) => file.set(bytes, at);
  put(0, [0x4d, 0x5a]);
  put(0x3c, u32(0x80));
  put(0x80, [0x50, 0x45, 0, 0]);
  put(0x84, [...u16(0x14c), ...u16(1), ...u32(0), ...u32(0), ...u32(0), ...u16(0xe0), ...u16(0x2102)]);
  const opt = 0x98;
  put(opt, u16(0x10b));
  put(opt + 92, u32(16));
  put(opt + 96 + 14 * 8, [...u32(0x2000), ...u32(72)]);
  const sec = opt + 0xe0;
  put(sec, [...new TextEncoder().encode(".text"), 0, 0, 0]);
  put(sec + 8, [...u32(text.length), ...u32(0x2000), ...u32(file.length - 0x200), ...u32(0x200)]);
  put(0x200, text);
  return file;
}
