// @typelith/compiler/hir The DefKey path of a macro's literal class (macro-api.ts literalObject).
import { canonHash64Hex } from "../shared/hash.ts";

/** The parts of a dev-build site identity (macro-api.ts DeclarationIdentity) the name depends on. */
export interface LiteralSite {
  readonly parent: string;
  readonly name: string;
  readonly target: string | undefined;
  readonly ordinal: number;
  readonly jsxKeyed?: boolean;
}

/** A literal member as far as its kind goes (macro-api.ts MacroObjectMember). */
export type LiteralMemberShape = { readonly name: string } & ({ readonly value: unknown } | { readonly get?: unknown; readonly set?: unknown });

/**
 * Hot reload pairs classes by DefKey. The expansion ordinal is positional: an edit that adds or removes a macro site
 * renumbers every later one, so a dev build names the literal after its site's declaration identity (the lexical key
 * Lapis Refresh also uses) plus the literal's member shape: one site can make several literals (a reactive child adds
 * one before the props object), and an unrelated literal must never inherit another one's class. An ambiguous identity
 * (no resolvable target, e.g. `<Dialog.Title>`) still only counts its lexical siblings, so it names the class too;
 * `_<n>` keeps colliding names unique (`taken`). A deferred-getter literal names its class before building it.
 */
export function literalClassPath(site: LiteralSite | undefined, expansion: number, props: readonly LiteralMemberShape[],
  taken: (path: string) => boolean): string {
  const shape = props.map((p) => ("value" in p ? "v" : ("get" in p && p.get !== undefined ? "g" : "") +
    ("set" in p && p.set !== undefined ? "s" : "")) + p.name);
  const stem = site === undefined ? `$obj$macro${expansion}` : "$obj$site" + canonHash64Hex([site.parent, site.name,
    site.target ?? "", String(site.ordinal), site.jsxKeyed === undefined ? "" : String(site.jsxKeyed), ...shape]
    .map(part => part.length + ":" + part).join(""));
  let path = stem;
  for (let n = 1; taken(path); n++) path = `${stem}_${n}`;
  return path;
}
