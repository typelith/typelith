// The TIR segment being written: rows of nodes, declarations, bindings, imports and exports over one string table, in the layout of
// hir/schema.ts and hir/tree/segment.ts. hir/wire/wire.ts encodes it.
import { DECL_STRIDE, NO_OWNER_DECL, WorkStringTable, type NativeBinding } from "../../../hir/tree/segment.ts";
import { encodeRawWire } from "../../../hir/wire/wire.ts";
import { asStrId, type AlignedBuffer8, type ModuleKey } from "../../../hir/ids.ts";

// The checker holds a lone surrogate, and a character of the range U+FDD0..U+FDEF itself, as three characters of that range: a lead and two
// digits of its code, which is 0x800 more for the latter (tsrs_core stringutil).
const ESCAPED = /[\ufdd0-\ufdd8][\ufde0-\ufdef]{2}/g;
const unescape = (s: string): string => {
  const code = (s.charCodeAt(0) - 0xfdd0) << 8 | (s.charCodeAt(1) - 0xfde0) << 4 | s.charCodeAt(2) - 0xfde0;
  return String.fromCharCode(code < 0x800 ? 0xd800 + code : 0xfdd0 + code - 0x800);
};

/** `Int32Array.from` converts each value through the general path of the library. */
function packed(all: readonly number[]): Int32Array {
  const out = new Int32Array(all.length);
  for (let i = 0; i < all.length; i++) out[i] = all[i]!;
  return out;
}
function hasReserved(text: string): boolean {
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) >= 0xfdd0 && text.charCodeAt(i) <= 0xfdd8) return true;
  return false;
}

export class Segment {
  readonly strings = new WorkStringTable();
  /** The rows of the texts as the checker holds them */
  private readonly ids = new Map<string, number>();
  /** 4 words a node: kind and flags, type, a, b; row 0 is none */
  readonly nodes: number[] = [0, 0, 0, 0];
  readonly pos: number[] = [0];
  readonly extra: number[] = [0];
  readonly imports: number[] = [];
  readonly exports: number[] = [];
  readonly decls: number[] = [];
  readonly binds: number[] = [0, 0, 0, 0];
  readonly roots: number[] = [];
  /** It holds nodes that only a macro consumes (TK_JSX_*, TK_DECORATOR). */
  hasMacros = false;
  readonly moduleKey: string;
  native: NativeBinding | undefined;

  constructor(moduleKey: string) {
    this.moduleKey = moduleKey;
    this.str(moduleKey);
  }

  str(text: string): number {
    let id = this.ids.get(text);
    if (id === undefined) this.ids.set(text, id = this.strings.intern(hasReserved(text) ? text.replace(ESCAPED, unescape) : text) as number);
    return id;
  }
  text(id: number): string { return this.strings.get(asStrId(id)); }

  node(kind: number, flags: number, type: number, a: number, b: number, pos: number): number {
    this.nodes.push((kind & 0xffff) | (flags & 0xffff) << 16, type, a, b);
    return this.pos.push(pos) - 1;
  }
  kindOf(node: number): number { return this.nodes[node * 4]! & 0xffff; }
  typeOf(node: number): number { return this.nodes[node * 4 + 1]!; }
  firstOf(node: number): number { return this.nodes[node * 4 + 2]!; }
  setType(node: number, type: number): void { this.nodes[node * 4 + 1] = type; }

  /** The row of the extra pool that the next words get */
  private words(...parts: readonly (readonly number[])[]): number {
    const at = this.extra.length;
    for (const part of parts) for (const w of part) this.extra.push(w);
    return at;
  }
  slice(kind: number, flags: number, type: number, items: readonly number[], pos: number): number {
    return this.node(kind, flags, type, items.length === 0 ? 0 : this.words(items), items.length, pos);
  }
  headSlice(kind: number, flags: number, type: number, head: number, items: readonly number[], pos: number): number {
    return this.node(kind, flags, type, head, this.words([items.length], items), pos);
  }
  struct(kind: number, flags: number, type: number, head: number, slots: readonly number[], pos: number): number {
    return this.node(kind, flags, type, head, this.words(slots), pos);
  }
  call(kind: number, flags: number, type: number, callee: number, args: readonly number[], typeArgs: readonly number[], pos: number): number {
    return this.node(kind, flags, type, callee, this.words([args.length, typeArgs.length], args, typeArgs), pos);
  }
  /** [target, count, count, arguments, type arguments] */
  jsx(kind: number, type: number, tag: number, factory: number, args: readonly number[], typeArgs: readonly number[], pos: number): number {
    return this.node(kind, 0, type, tag, this.words([factory, args.length, typeArgs.length], args, typeArgs), pos);
  }
  callOn(kind: number, flags: number, type: number, receiver: number, target: number, args: readonly number[], pos: number): number {
    return this.node(kind, flags, type, receiver, this.words([target, args.length, 0], args), pos);
  }

  /** Fills a slot of a struct node. */
  setSlot(node: number, slot: number, value: number): void { this.extra[this.nodes[node * 4 + 3]! + slot] = value; }

  // ---- side tables. A DefRef is twice the row plus 2, odd for an import.

  addImport(module: string, path: string, kind: number, type: number): number {
    return this.imports.push(this.str(module), this.str(path), kind, type) >> 1 | 1;
  }
  /** `owner` is the class of a member, 0 for none. `path` is only the unique key; `name` is the plain name in JavaScript. */
  addDecl(path: string, name: string, kind: number, type: number, flags: number, owner = 0): number {
    this.decls.push(this.str(path), this.str(name), kind, type, flags, 0, owner === 0 ? NO_OWNER_DECL : (owner >> 1) - 1, 0, 0, 0);
    return this.decls.length / DECL_STRIDE << 1;
  }
  private column(ref: number, column: number): number { return ((ref >> 1) - 1) * DECL_STRIDE + column; }
  setBody(ref: number, body: number): void { this.decls[this.column(ref, 5)] = body; }
  declPath(ref: number): string { return this.text(this.decls[this.column(ref, 0)]!); }
  addDeclFlags(ref: number, flags: number): void { this.decls[this.column(ref, 4)]! |= flags; }
  declType(ref: number): number { return this.decls[this.column(ref, 3)]!; }
  /** Words beside a declaration (declVarianceCodes): [0, count, words…] in the extra pool */
  setSideWords(ref: number, words: readonly number[]): void { this.decls[this.column(ref, 9)] = this.words([0, words.length], words); }
  addExport(name: string, target: number, from: string, flags: number): void {
    this.exports.push(this.str(name), target, from === "" ? 0 : this.str(from), flags);
  }
  addBind(name: string, type: number, kind: number, owner: number): number {
    return this.binds.push(this.str(name), type, kind, owner) / 4 - 1;
  }
  addBindFlags(bind: number, flags: number): void { this.binds[bind * 4 + 2]! |= flags; }
  bindType(bind: number): number { return this.binds[bind * 4 + 1]!; }

  encode(typeWords: Int32Array, lineStarts: Uint32Array | undefined, shared = false): AlignedBuffer8 {
    return encodeRawWire({
      stage: "tir", native: this.native, moduleKey: this.moduleKey as ModuleKey, hasMacroCalls: this.hasMacros, strings: this.strings,
      importWords: packed(this.imports), exportWords: packed(this.exports), declWords: packed(this.decls), roots: packed(this.roots),
      typeWords, bindWords: packed(this.binds), nodes: packed(this.nodes), extra: packed(this.extra), pos: Uint32Array.from(this.pos),
      origin: new Int32Array(this.pos.length), lineStarts, expansionWords: new Int32Array(0),
    }, shared);
  }
}
