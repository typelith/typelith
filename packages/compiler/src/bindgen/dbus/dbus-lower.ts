// Introspection supplies the declaration IR and the wire signatures used
// by lith-dbus. Signals return match leases. File descriptors are DBusFd handles.
import { IrError, Unsupported, projection, skipUnsupported, type Projection, type IrType, canDeclareMember, memberId, tableRows, type IrParam, ScopeNamer, isIdent } from "../ir.ts";
import { NO_REPLY, parseDBusType, printDBusType, type DArg, type DInterface, type DType } from "./dbus-xml.ts";

/** How the D-Bus Transport performs a method id (signatures are D-Bus signature strings). */
export interface DBusMember {
  /** proxy: make a proxy handle (no I/O); call: a method call; get / set: a property through org.freedesktop.DBus.Properties;
   *  signal: AddMatch + deliver to the callback. */
  readonly kind: "proxy" | "call" | "get" | "set" | "signal";
  readonly interface: string;
  readonly member: string;
  /** call: the in-arguments; set: the property type; signal: the signal's arguments. */
  readonly in: string;
  /** call: the out-arguments; get: the property type. */
  readonly out: string;
  /** org.freedesktop.DBus.Method.NoReply: sent without waiting for a reply. */
  readonly noReply?: true;
}

export interface DBusLowered extends Projection {
  /** Method id → member, for every method of every class (the closure trims it to what is projected). */
  readonly members: Readonly<Record<string, DBusMember>>;
  /** Class name → D-Bus interface name. */
  readonly interfaces: Readonly<Record<string, string>>;
  /** Why an interface was not projected at all, by its D-Bus name and by its class name. */
  readonly refused: Readonly<Record<string, string>>;
}

/** The `DBusValue` cases in tag order: the same list as crates/lith-dbus `bincode::VARIANT_CASES`. */
export const VARIANT_CASES: ReadonlyArray<readonly [string, ReadonlyArray<readonly [string, IrType]>]> = [
  ["bool", [["value", "bool"]]],
  ["byte", [["value", "u8"]]],
  ["int16", [["value", "i16"]]],
  ["uint16", [["value", "u16"]]],
  ["int32", [["value", "i32"]]],
  ["uint32", [["value", "u32"]]],
  ["int64", [["value", "i64"]]],
  ["uint64", [["value", "u64"]]],
  ["double", [["value", "f64"]]],
  ["string", [["value", "string"]]],
  ["objectPath", [["value", "string"]]],
  ["signature", [["value", "string"]]],
  ["bytes", [["value", "bytes"]]],
  ["array", [["signature", "string"], ["items", { array: { ref: "DBusValue" } }]]],
  ["dict", [["keySignature", "string"], ["valueSignature", "string"], ["entries", { array: { ref: "DBusEntry" } }]]],
  ["struct", [["fields", { array: { ref: "DBusValue" } }]]],
  ["variant", [["value", { opt: { ref: "DBusValue" } }]]],
  ["fd", [["value", "u32"]]],
];
const BUILTIN_DECLS: unknown[] = [
  { kind: "enum", name: "DBusValue", cases: VARIANT_CASES.map(([name, fields]) => ({ name, fields: fields.map(([n, type]) => ({ name: n, type })) })) },
  { kind: "struct", name: "DBusEntry", fields: [{ name: "key", type: { ref: "DBusValue" } }, { name: "value", type: { ref: "DBusValue" } }] },
  { kind: "enum", name: "DBusBus", cases: [{ name: "session" }, { name: "system" }, { name: "address", fields: [{ name: "address", type: "string" }] }] },
  { kind: "class", name: "DBusMatch", methods: [] },
];
const BUILTIN_NAMES = new Set(["DBusValue", "DBusEntry", "DBusBus", "DBusMatch"]);

const LEASE_OWN = new Set(["close", "handle", "proxy"]);

const SCALAR: Readonly<Record<string, string>> = { y: "u8", b: "bool", n: "i16", q: "u16", i: "i32", u: "u32", x: "i64", t: "u64", d: "f64", s: "string", o: "string", g: "string", h: "u32" };

/** `parent_window` / `app-name` / `Version` → `parentWindow` / `appName` / `version`. */
export function camel(s: string): string {
  const parts = s.split(/[_\-]+/).filter(p => p !== "");
  return parts.map((p, i) => i === 0 ? p[0]!.toLowerCase() + p.slice(1) : p[0]!.toUpperCase() + p.slice(1)).join("");
}
export const pascal = (s: string): string => { const c = camel(s); return c === "" ? c : c[0]!.toUpperCase() + c.slice(1); };

export function lowerDBus(interfaces: readonly DInterface[], module: string): DBusLowered {
  const skipped: string[] = [];
  const decls: unknown[] = [...BUILTIN_DECLS];
  const members: Record<string, DBusMember> = {};
  const ifaceOf: Record<string, string> = {};
  const structs = new Map<string, string>(); // signature → struct name
  const declNames = new Set(BUILTIN_NAMES);
  const refused: Record<string, string> = {};

  const struct = (base: string, fields: IrParam[]): string => {
    let name = base;
    for (let i = 2; declNames.has(name); i++) name = `${base}${i}`;
    declNames.add(name);
    decls.push({ kind: "struct", name, fields });
    return name;
  };
  const type = (t: DType, hint: string): IrType => {
    switch (t.k) {
      case "basic":
        return SCALAR[t.code]!;
      case "variant": return { ref: "DBusValue" };
      case "array":
        if (t.of.k === "basic" && t.of.code === "y") return "bytes";
        return { array: type(t.of, hint) };
      case "dict":
        if (t.key.k === "basic" && t.key.code === "d") throw new Unsupported("a dict keyed by double has no TypeScript map key");
        return { map: [type(t.key, hint), type(t.value, hint + "Value")] };
      case "struct": {
        const sig = printDBusType(t);
        const existing = structs.get(sig);
        if (existing !== undefined) return { ref: existing };
        const fields = t.fields.map((f, i) => ({ name: `f${i}`, type: type(f, `${hint}F${i}`) }));
        const name = struct(isIdent(hint) ? hint : "DBusStruct", fields);
        structs.set(sig, name);
        return { ref: name };
      }
    }
  };
  /** Parameters of D-Bus args: camel-cased names (`arg<i>` when missing or not an identifier), unique. */
  const params = (args: readonly DArg[], hint: string): IrParam[] => {
    const names = ScopeNamer.parameters(args.map(a => camel(a.name ?? "")));
    return args.map((a, i) => ({
      name: names[i]!,
      type: type(parseDBusType(a.type), hint + pascal(a.name ?? `Arg${i}`)),
    }));
  };
  const sigOf = (args: readonly DArg[]): string => args.map(a => a.type).join("");

  for (const iface of interfaces) {
    const cls = iface.name.slice(iface.name.lastIndexOf(".") + 1);
    const where = iface.name;
    const refuse = (why: string, byClass: boolean): void => {
      const text = `${where}: ${why}`;
      skipped.push(text);
      refused[iface.name] = text;
      if (byClass) refused[cls] = text;
    };
    if (!isIdent(cls) || cls.endsWith("Batch") || BUILTIN_NAMES.has(cls)) { refuse(`the class name "${cls}" is reserved or not an identifier`, true); continue; }
    if (declNames.has(cls)) { refuse(`another interface already projects as class "${cls}" (project it separately)`, false); continue; }
    declNames.add(cls);
    ifaceOf[cls] = iface.name;
    const methods: unknown[] = [];
    const taken = new Set(["close", "handle", "proxy"]);
    methods.push({ name: "proxy", static: true, params: [{ name: "bus", type: { ref: "DBusBus" } }, { name: "destination", type: "string" },
      { name: "path", type: "string" }], returns: { ref: cls } });
    members[memberId(module, cls, "proxy")] = { kind: "proxy", interface: iface.name, member: "", in: "", out: "" };
    const add = (wanted: string, at: string, build: () => { method: Record<string, unknown>; member: DBusMember }): void => {
      // the Lease's own members and the factory keep their names, and a reserved word is no member name here either
      // (Secret Service `Item.Delete`): a D-Bus member of such a name gets a `dbus` prefix
      const prefixed = `dbus${wanted[0]!.toUpperCase()}${wanted.slice(1)}`;
      const name = LEASE_OWN.has(wanted) || (!isIdent(wanted) && isIdent(prefixed)) ? prefixed : wanted;
      if (!canDeclareMember(skipped, taken, cls, at, name)) return;
      // structs a refused member started are dropped with it
      const mark = decls.length, structMark = new Map(structs);
      try {
        const { method, member } = build();
        taken.add(name);
        methods.push({ name, ...method });
        members[memberId(module, cls, name)] = member;
      } catch (e) {
        skipUnsupported(skipped, at, e);
        for (const d of decls.splice(mark)) declNames.delete((d as { name: string }).name);
        structs.clear();
        for (const [k, v] of structMark) structs.set(k, v);
      }
    };
    for (const m of iface.methods) {
      const at = `${where}.${m.name}`;
      add(camel(m.name), at, () => {
        const ins = m.args.filter(a => a.direction === "in");
        const outs = m.args.filter(a => a.direction === "out");
        const hint = cls + pascal(m.name);
        const ps = params(ins, hint);
        let returns: IrType = "void";
        if (outs.length === 1) returns = type(parseDBusType(outs[0]!.type), hint + pascal(outs[0]!.name ?? "Result"));
        else if (outs.length > 1) returns = { ref: struct(isIdent(`${hint}Reply`) ? `${hint}Reply` : "DBusReply", params(outs, hint)) };
        const noReply = m.annotations[NO_REPLY] === "true";
        if (noReply && outs.length > 0) throw new Unsupported("NoReply with out-arguments");
        return { method: { params: ps, returns, async: true },
          member: { kind: "call", interface: iface.name, member: m.name, in: sigOf(ins), out: sigOf(outs), ...(noReply ? { noReply: true as const } : {}) } };
      });
    }
    for (const p of iface.properties) {
      const at = `${where}.${p.name} (property)`;
      const t = (): IrType => type(parseDBusType(p.type), cls + pascal(p.name));
      if (p.access !== "write") add("get" + pascal(p.name), at, () => ({ method: { returns: t(), async: true },
        member: { kind: "get", interface: iface.name, member: p.name, in: "", out: p.type } }));
      if (p.access !== "read") add("set" + pascal(p.name), at, () => ({ method: { params: [{ name: "value", type: t() }], async: true },
        member: { kind: "set", interface: iface.name, member: p.name, in: p.type, out: "" } }));
    }
    for (const s of iface.signals) {
      const at = `${where}.${s.name} (signal)`;
      add(`on${pascal(s.name)}`, at, () => {
        const ps = params(s.args, cls + pascal(s.name));
        return { method: { params: [{ name: "handler", type: { callback: { params: ps, mode: "async" } } }], returns: { ref: "DBusMatch" }, async: true },
          member: { kind: "signal", interface: iface.name, member: s.name, in: sigOf(s.args), out: "" } };
      });
    }
    decls.push({ kind: "class", name: cls, methods, requires: { dbusInterfaces: [iface.name] } });
  }
  return { ...projection("linux", module, decls, skipped), members, interfaces: ifaceOf, refused };
}

/** The `<x>.dbus.gen.ts` member table of the projected classes (keys sorted: deterministic). */
export function emitDBusTable(members: Readonly<Record<string, DBusMember>>, classes: ReadonlySet<string>, module: string, roots: readonly string[]): string {
  const out = [
    "// SPDX-License-Identifier: MIT",
    `// Generated by \`lith bindgen dbus\`: the D-Bus members of module ${module}, roots ${roots.join(", ")}.`,
    "// Do not edit: re-run lith bindgen. The D-Bus Transport performs a method id by this table. After an instance method's",
    "// handle, a call / set request is the Bincode-LE of `in` and a call / get result that of `out` (crates/lith-dbus",
    "// bincode); a signal request is the u64 callback id the handler was registered as, called with the Bincode-LE of `in`.",
    "export interface DBusMember {",
    '  readonly kind: "proxy" | "call" | "get" | "set" | "signal";',
    "  readonly interface: string;",
    "  readonly member: string;",
    "  readonly in: string;",
    "  readonly out: string;",
    "  readonly noReply?: true;",
    "}",
    "export const DBUS_MEMBERS: Readonly<Record<string, DBusMember>> = {",
    ...tableRows(members, classes, true),
    "};",
  ];
  return out.join("\n") + "\n";
}

/** The interface declaration text of `crates/lith-dbus` `exports::parse_interface` for one introspected interface. */
export function dbusExportDecl(iface: DInterface): string {
  const sig = (args: readonly DArg[]): string => args.length === 0 ? "-" : args.map(a => a.type).join("");
  const lines = [`interface ${iface.name}`];
  for (const m of iface.methods) lines.push(`method ${m.name} ${sig(m.args.filter(a => a.direction === "in"))} ${sig(m.args.filter(a => a.direction === "out"))}`);
  for (const p of iface.properties) {
    if (p.access === "write") throw new IrError(`${iface.name}.${p.name}: cannot export a write-only property`);
    lines.push(`property ${p.name} ${p.type} ${p.access === "read" ? "r" : "rw"}`);
  }
  for (const s of iface.signals) lines.push(`signal ${s.name} ${sig(s.args)}`);
  return lines.join("\n") + "\n";
}

/**
 * `<x>.dbus-export.gen.ts` (`lith bindgen dbus --export-decls`): the declaration text of each named interface, ready for
 * `DBusExporter.register` in @typelith/bindgen-dbus, so a program that must *be* the service (an MPRIS player, a StatusNotifierItem, an
 * agent) states its interface from the same introspection XML the proxies come from. Keys are the D-Bus interface names.
 */
export function emitDBusExportDecls(interfaces: readonly DInterface[], names: readonly string[]): string {
  const chosen = interfaces.filter(i => names.includes(i.name));
  const out = [
    "// SPDX-License-Identifier: MIT",
    "// Generated by `lith bindgen dbus --export-decls`: the interfaces a program exports as a D-Bus service, in the text",
    "// format of crates/lith-dbus exports::parse_interface (method <Name> <in> <out> / property <Name> <type> r|rw / signal <Name> <sig>;",
    '// "-" is no arguments). Do not edit: re-run lith bindgen.',
    "export const DBUS_EXPORT_DECLS: Readonly<Record<string, string>> = {",
    ...chosen.map(i => `  ${JSON.stringify(i.name)}: ${JSON.stringify(dbusExportDecl(i))},`),
    "};",
  ];
  return out.join("\n") + "\n";
}
