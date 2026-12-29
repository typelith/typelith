// The module that is being written: its file, its segment and type table, and what was wrong with it.
import * as q from "lith:native:checker";
import {
  declarations, end, exportSymbol, fileName, fileOf, isDeclarationFile, kind, nodeName, symbolOfDeclaration, text, tokenPos, type Checker, type Node, type Sym,
} from "../checker.gen.ts";
import { Tree, fileKey, isStdKey, type ModuleParams, type RawDiag } from "../nodes.ts";
import { Segment } from "./segment.ts";
import { TypeWords } from "./type-words.ts";

/** A syntax kind in words: "get accessor" */
export const kindText = (n: Node): string => q.kindName(kind(n)).replace(/(?<=.)[A-Z]/g, " $&").toLowerCase();
/** " (declared in <file>)" for the first of the declarations */
export const declarationSite = (all: readonly Node[]): string => all.length === 0 ? "" : ` (declared in ${fileName(fileOf(all[0]!)).replace(/^.*\//, "")})`;

export class Unit {
  readonly c: Checker;
  readonly file: Node;
  readonly params: ModuleParams;
  readonly seg: Segment;
  readonly types: TypeWords;
  readonly found: RawDiag[] = [];
  /** Where a type that cannot be written is reported */
  at: Node;
  private readonly keys = new Map<Node, string>();
  private readonly trees = new Map<Node, Tree>();

  constructor(c: Checker, file: Node, params: ModuleParams) {
    this.c = c;
    this.file = this.at = file;
    this.params = params;
    this.seg = new Segment(params.moduleKey);
    this.types = new TypeWords(this.seg);
  }

  get isUser(): boolean { return this.params.role === "user"; }
  pos(n: Node): number { return n === 0 ? 0 : tokenPos(n, this.file); }
  report(n: Node, code: string, message: string): void {
    this.found.push({ pos: this.pos(n), end: n === 0 ? 0 : end(n), code, message });
  }
  unsupported(n: Node, what: string): void { this.report(n, "TSS8001", `${what} is not supported`); }
  /** Runs `f`; a type that it cannot write is reported at `n`. */
  within<T>(n: Node, f: () => T): T {
    const before = this.at;
    this.at = n;
    const out = f();
    this.at = before;
    return out;
  }

  /** The nodes of a file */
  tree(file: Node): Tree {
    let tree = this.trees.get(file);
    if (tree === undefined) this.trees.set(file, tree = new Tree(file));
    return tree;
  }
  /** The key of the module that a node is in */
  keyOf(n: Node): string {
    const file = fileOf(n);
    let key = this.keys.get(file);
    if (key === undefined) this.keys.set(file, key = fileKey(this.params, fileName(file)));
    return key;
  }
  isDeclared(n: Node): boolean { return isDeclarationFile(fileOf(n)); }
  /** Every declaration of the symbol is in a declaration file of the library. */
  isLibrary(sym: Sym): boolean {
    const all = sym === 0 ? [] : declarations(sym);
    return all.length > 0 && all.every((d) => this.isDeclared(d) && isStdKey(this.keyOf(d)));
  }
  /** The symbol that a declaration makes, the exported one of a pair */
  symbolOf(declaration: Node): Sym {
    const sym = symbolOfDeclaration(this.c, declaration);
    return sym === 0 ? sym : exportSymbol(this.c, sym) || sym;
  }
  nameText(n: Node): string { return nodeName(n) ? text(nodeName(n)) : ""; }
}
