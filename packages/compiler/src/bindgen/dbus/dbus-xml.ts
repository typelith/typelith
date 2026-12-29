// `lith bindgen dbus` reader: the D-Bus Introspection XML format (the introspection DTD of the D-Bus
// spec: node / interface / method / signal / property / arg / annotation), as /usr/share/dbus-1/interfaces/*.xml ships it
// and as `org.freedesktop.DBus.Introspectable.Introspect` answers. The XML subset read is what those documents use: the
// prolog, a DOCTYPE, comments, CDATA, elements with quoted attributes and the five named / numeric character references.
// Elements of other names (e.g. `doc:doc` documentation) are skipped with their content. Nothing is guessed: a malformed
// document is a DBusXmlError with its line.
export class DBusXmlError extends Error {}

export interface XmlElement {
  readonly name: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: readonly XmlElement[];
  readonly line: number;
}

const NAMED: Readonly<Record<string, string>> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

/** Parses the document's root element (with its element children; text is dropped). */
export function parseXml(src: string): XmlElement {
  let at = 0;
  // counted onward from the last offset asked for (offsets only grow)
  let line = 1, counted = 0;
  const lineAt = (i: number): number => {
    for (; counted < i; counted++) if (src[counted] === "\n") line++;
    return line;
  };
  const fail = (m: string): never => { throw new DBusXmlError(`line ${lineAt(at)}: ${m}`); };
  const skipTo = (end: string, what: string): void => {
    const i = src.indexOf(end, at);
    if (i < 0) fail(`unterminated ${what}`);
    at = i + end.length;
  };
  const decode = (s: string): string => s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);|&/g, (_m: string, ...groups: unknown[]) => {
    const ref = groups[0];
    if (typeof ref !== "string") return fail("a bare & (write &amp;)");
    if (ref.startsWith("#")) {
      const code = ref.startsWith("#x") ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : fail(`&${ref}; is past the last character`);
    }
    const v = NAMED[ref];
    return v ?? fail(`unknown entity &${ref};`);
  });
  /** Skips text, comments, PIs and CDATA up to the next tag; true when one starts at `at`. */
  const misc = (): boolean => {
    for (;;) {
      const lt = src.indexOf("<", at);
      if (lt < 0) { at = src.length; return false; }
      at = lt;
      if (src.startsWith("<!--", at)) skipTo("-->", "comment");
      else if (src.startsWith("<?", at)) skipTo("?>", "processing instruction");
      else if (src.startsWith("<![CDATA[", at)) skipTo("]]>", "CDATA section");
      else if (src.startsWith("<!DOCTYPE", at)) {
        // a DOCTYPE may hold an internal subset in [...]
        const bracket = src.indexOf("[", at), close = src.indexOf(">", at);
        if (bracket >= 0 && bracket < close) { at = bracket; skipTo("]", "DOCTYPE subset"); skipTo(">", "DOCTYPE"); }
        else skipTo(">", "DOCTYPE");
      } else return true;
    }
  };
  const NAME = /[A-Za-z_:][-A-Za-z0-9_:.]*/y;
  const name = (): string => {
    NAME.lastIndex = at;
    const m = NAME.exec(src);
    if (m === null) return fail("expected a name");
    at = NAME.lastIndex;
    return m[0];
  };
  const ws = (): void => { while (at < src.length && " \t\r\n".includes(src[at]!)) at++; };
  const element = (): XmlElement => {
    const line = lineAt(at);
    at++; // <
    const tag = name();
    const attrs: Record<string, string> = {};
    for (;;) {
      ws();
      if (src.startsWith("/>", at)) { at += 2; return { name: tag, attrs, children: [], line }; }
      if (src[at] === ">") { at++; break; }
      const key = name();
      ws();
      if (src[at] !== "=") fail(`attribute ${key} has no value`);
      at++;
      ws();
      const q = src[at];
      if (q !== '"' && q !== "'") fail(`attribute ${key}: a quoted value`);
      const end = src.indexOf(q!, at + 1);
      if (end < 0) fail(`attribute ${key}: unterminated value`);
      if (Object.hasOwn(attrs, key)) fail(`attribute ${key} twice`);
      attrs[key] = decode(src.slice(at + 1, end));
      at = end + 1;
    }
    const children: XmlElement[] = [];
    for (;;) {
      if (!misc()) fail(`<${tag}> (line ${line}) is not closed`);
      if (src.startsWith("</", at)) {
        at += 2;
        const close = name();
        if (close !== tag) fail(`</${close}> closes <${tag}> (line ${line})`);
        ws();
        if (src[at] !== ">") fail(`</${close}: expected >`);
        at++;
        return { name: tag, attrs, children, line };
      }
      children.push(element());
    }
  };
  if (!misc()) fail("no root element");
  const root = element();
  if (misc()) fail("content after the root element");
  return root;
}

export type Direction = "in" | "out";
export interface DArg { readonly name: string | undefined; readonly type: string; readonly direction: Direction }
export type Annotations = Readonly<Record<string, string>>;
export interface DMethod { readonly name: string; readonly args: readonly DArg[]; readonly annotations: Annotations; readonly line: number }
export interface DSignal { readonly name: string; readonly args: readonly DArg[]; readonly annotations: Annotations; readonly line: number }
export interface DProperty {
  readonly name: string;
  readonly type: string;
  readonly access: "read" | "write" | "readwrite";
  readonly annotations: Annotations;
  readonly line: number;
}
export interface DInterface {
  readonly name: string;
  readonly methods: readonly DMethod[];
  readonly signals: readonly DSignal[];
  readonly properties: readonly DProperty[];
  readonly annotations: Annotations;
  readonly line: number;
}

export const NO_REPLY = "org.freedesktop.DBus.Method.NoReply";

/** What a caller of `i` depends on, one line per member (argument names and documentation do not matter). */
function contract(i: DInterface): string[] {
  const args = (as: readonly DArg[], d: Direction): string => as.filter(a => a.direction === d).map(a => a.type).join("");
  return [
    ...i.methods.map(m => `method ${m.name}(${args(m.args, "in")}) → (${args(m.args, "out")})${m.annotations[NO_REPLY] === "true" ? " without a reply" : ""}`),
    ...i.signals.map(s => `signal ${s.name}(${args(s.args, "out")})`),
    ...i.properties.map(p => `property ${p.name}: ${p.type} (${p.access})`),
  ];
}

/** The interfaces of an introspection document: the root node's and its child nodes', each interface name once. */
export function parseIntrospection(src: string): DInterface[] {
  const root = parseXml(src);
  if (root.name !== "node") throw new DBusXmlError(`line ${root.line}: the root element is <${root.name}>, not <node>`);
  const out: DInterface[] = [];
  const seen = new Map<string, DInterface>();
  const need = (e: XmlElement, key: string): string => {
    const v = e.attrs[key];
    if (v === undefined || v === "") throw new DBusXmlError(`line ${e.line}: <${e.name}> without ${key}`);
    return v;
  };
  const annotations = (e: XmlElement): Annotations => {
    const a: Record<string, string> = {};
    for (const c of e.children) if (c.name === "annotation") a[need(c, "name")] = c.attrs.value ?? "";
    return a;
  };
  const args = (e: XmlElement, signal: boolean): DArg[] => e.children.filter(c => c.name === "arg").map((c) => {
    const d = c.attrs.direction ?? (signal ? "out" : "in");
    if (d !== "in" && d !== "out") throw new DBusXmlError(`line ${c.line}: direction "${d}"`);
    if (signal && d !== "out") throw new DBusXmlError(`line ${c.line}: a signal argument is direction="out"`);
    return { name: c.attrs.name === "" ? undefined : c.attrs.name, type: need(c, "type"), direction: d };
  });
  const walk = (node: XmlElement): void => {
    for (const c of node.children) {
      if (c.name === "node") { walk(c); continue; }
      if (c.name !== "interface") continue;
      const name = need(c, "name");
      const methods: DMethod[] = [];
      const signals: DSignal[] = [];
      const properties: DProperty[] = [];
      for (const m of c.children) {
        if (m.name === "method") methods.push({ name: need(m, "name"), args: args(m, false), annotations: annotations(m), line: m.line });
        else if (m.name === "signal") signals.push({ name: need(m, "name"), args: args(m, true), annotations: annotations(m), line: m.line });
        else if (m.name === "property") {
          const access = need(m, "access");
          if (access !== "read" && access !== "write" && access !== "readwrite") throw new DBusXmlError(`line ${m.line}: access "${access}"`);
          properties.push({ name: need(m, "name"), type: need(m, "type"), access, annotations: annotations(m), line: m.line });
        }
      }
      const found: DInterface = { name, methods, signals, properties, annotations: annotations(c), line: c.line };
      const prev = seen.get(name);
      if (prev === undefined) { seen.set(name, found); out.push(found); continue; }
      // a child node implementing an interface again (Peer, Properties…): one declaration is enough, if it is the same one
      const [a, b] = [contract(prev), contract(found)];
      const at = a.find(m => !b.includes(m)) ?? b.find(m => !a.includes(m));
      if (at !== undefined) throw new DBusXmlError(`interface ${name} is declared twice with different members (lines ${prev.line} and ${found.line}): ${at} is only in one of them`);
    }
  };
  walk(root);
  return out;
}

type BasicCode = "y" | "b" | "n" | "q" | "i" | "u" | "x" | "t" | "d" | "s" | "o" | "g" | "h";
/** One complete D-Bus type, as the signature grammar has it. */
export type DType =
  | { readonly k: "basic"; readonly code: BasicCode }
  | { readonly k: "variant" }
  | { readonly k: "array"; readonly of: DType }
  | { readonly k: "dict"; readonly key: DType; readonly value: DType }
  | { readonly k: "struct"; readonly fields: readonly DType[] };

/** Parses a signature holding exactly one complete type (an arg / property type), with the spec's limits. */
export function parseDBusType(sig: string): DType {
  if (sig.length > 255) throw new DBusXmlError(`signature "${sig}": longer than 255 bytes`);
  let at = 0;
  const bad = (m: string): never => { throw new DBusXmlError(`signature "${sig}": ${m}`); };
  const one = (arrays: number, structs: number): DType => {
    const c = sig[at++];
    if (c === undefined) return bad("missing element type");
    if ("ybnqiuxtdsogh".includes(c)) return { k: "basic", code: c as BasicCode };
    if (c === "v") return { k: "variant" };
    if (c === "a") {
      if (arrays >= 32) bad("arrays nested deeper than 32");
      if (sig[at] === "{") {
        at++;
        if (structs >= 32) bad("structs nested deeper than 32");
        const key = one(arrays + 1, structs + 1);
        if (key.k !== "basic") bad("a dict key must be a basic type");
        const value = one(arrays + 1, structs + 1);
        if (sig[at++] !== "}") bad("a dict entry has exactly two types");
        return { k: "dict", key, value };
      }
      return { k: "array", of: one(arrays + 1, structs) };
    }
    if (c === "(") {
      if (structs >= 32) bad("structs nested deeper than 32");
      const fields: DType[] = [];
      while (sig[at] !== ")") {
        if (at >= sig.length) bad("unterminated struct");
        fields.push(one(arrays, structs + 1));
      }
      at++;
      if (fields.length === 0) bad("an empty struct");
      return { k: "struct", fields };
    }
    return bad(`unexpected '${c}'`);
  };
  const t = one(0, 0);
  if (at !== sig.length) bad("more than one complete type");
  return t;
}

export function printDBusType(t: DType): string {
  switch (t.k) {
    case "basic": return t.code;
    case "variant": return "v";
    case "array": return "a" + printDBusType(t.of);
    case "dict": return `a{${printDBusType(t.key)}${printDBusType(t.value)}}`;
    case "struct": return `(${t.fields.map(printDBusType).join("")})`;
  }
}
