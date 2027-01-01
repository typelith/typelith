// Reviewed production call sites by generated module. Every exported function
// must have a disposition, including public helpers called inside a kernel.
import { checkGcConsumers, rustProduction, rustBody } from "./gc-consumers.mjs";
import { stripRustComments } from "../tools/gates/lex-strip.mjs";
import { relative, resolve } from "node:path";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const consumers = {
  "hir/types/type-walk.gen.ts": {
    "driver/watch/watch.ts": "typeEntryChildren",
    "hir/types/types.ts": "typeEntryChildren",
    "hir/types/canon-key-run.ts": "typeEntryChildren",
    "fe/assemble/classes.ts": "typeEntryChildren",
    "fe/assemble/reachability.ts": "typeEntryChildren",
    private: "signatureChildren delayedChildren",
  },
  "hir/types/subtype.gen.ts": {
    "driver/hot-reload/hot-admit.gen.ts": "replaySubtype",
    "mir/verification/mir-cert-verify.gen.ts": "entryOf",
    "hir/types/subtype-driver.ts": "classifyConvertWith replaySubtype resolvedId subtypeRowOk subtypeStep",
    "../../std/macros/serde/union.ts": "checkUnionDisjoint unionKind unionLiteral",
    "hir/types/template-match.ts": "entryOf expandFiniteStrings",
    "mir/ir/type-class.ts": "entryOf",
    "emit/functions/m5-argv.ts": "entryOf",
    "emit/functions/m5-type-check.ts": "entryOf",
    internal: "unwrapDelayed",
    private: "checkTypeArgs fixedParamsCompatible typeParamsCompatible checkTupleSubtype",
  },
  "mir/analysis/type-guards.gen.ts": {
    "mir/ir/type-class.ts": "guardAdmitsNullish guardStorageAtoms guardClassOf guardIsArrayLike guardRefKindOf guardRepOf",
    "mir/legalization/m4-legalize-rep.ts": "guardCaptureRep",
    "emit/functions/m5-type-check.ts": "guardRestriction guardStorageAtoms",
    "mir/optimization/m3-instantiate.ts": "guardStorageAtoms",
    "mir/ir/object-layout.ts": "guardAtomsOf",
  },
  "mir/optimization/opt-rules.gen.ts": {
    "mir/facts/m2-extract-summary.ts": "binopRange exactRangeFor unopRange",
    "mir/optimization/m3-instantiate.ts": "strictEqSense",
    "mir/optimization/m3-licm-bce.ts": "foldCompare",
    "mir/optimization/m3-gvn-fold.ts": "foldCompare foldStrictEq strictEqSense zeroIdentity",
    "mir/optimization/m3-narrow-int.ts": "binopRange clampedRange exactRange saturatedRange unopRange",
    "mir/legalization/m4-peephole-drc.ts": "rcPairCancels",
    internal: "mulMayBeNegZero modAdmits negAdmits",
    private: "unitStep",
  },
  "mir/legalization/drc-plan.gen.ts": {
    "mir/verification/mir-cert-verify.gen.ts": "fieldGuardBeforeRetain",
    "mir/legalization/m4-insert-drc.ts": "fieldWriteTier",
    "emit/functions/m5-function.ts": "fieldGuardBeforeRetain",
  },
  "mir/verification/mir-cert-verify.gen.ts": {
    "mir/optimization/m3-stack-reuse.ts": "stackLayoutPlan",
    "emit/functions/m5-function.ts": "stackInitValue",
    "mir/legalization/m4-legalize-rep.ts": "fixedResultRep rawType",
    "mir/legalization/m4-peephole-drc.ts": "birthAllocOp birthQuietAt birthOf",
    "mir/verification/verify.ts": "birthQuietAt handlersOk certFailureWith birthAllocOp birthOf blockCertOk gcCertFailureWith fixedResultRep hasRep stackObjects stackUseOk " +
      "birthEffectsOk replayFirst replayStack returnTypeUnconstrained gcVerifyMirInstanceCertWith stackInitValue paramUseOk",
    "driver/hot-reload/hot-evidence.ts": "gcVerifyMirInstanceCertWith",
    "driver/hot-reload/hot-admit.gen.ts": "gcVerifyMirInstanceCertWith",
  },
  "emit/ir/m5-abi.gen.ts": {},
  "driver/hot-reload/hot-admit.gen.ts": {
    "driver/watch/watch.ts": "hotGeneration checkHotPatch",
  },
  "emit/hot-reload/hot-commit-plan.gen.ts": {"emit/runtime/m5-program-units.ts": "planPatchSteps"},
  "mir/pipeline/hot-layout.gen.ts": {
    "emit/hot-reload/m5-hot-layout.ts": "missingFieldSeed",
  },
};

// A specification whose production implementation is the Rust runtime, in a compressed form a theorem
// proves equal (it is a plain Lean `def`, not a TypeScript export). The theorem must be in the reviewed manifest
// (audit.required, checked by Audit.lean) and every anchor must still be in the Rust file, so the refinement cannot
// silently drift from the code it describes.
export const refinements = {
  "LithFormal.EngineHotReload.slowPath.hotInstanceOf": {
    theorem: "LithFormal.EngineHotReload.slowPath.hot_instanceof_refines",
    rust: "../crates/lith-runtime/src/isolate/units.rs",
    signatures: ["unsafe fn register_rows(", "pub unsafe extern \"C\" fn lith_hot_instanceof("],
    anchors: {
      register_rows: [
        "if prior.0 >= have || prior.0 < TYPE_FIRST_GENERATED.0 { return None; }",
        "row.preorder = old.preorder;",
        "row.preorder_end = old.preorder_end;",
      ],
      lith_hot_instanceof: ["lo <= pre && pre < hi"],
    },
  },
};

function checkRefinements() {
  const required = new Set(readFileSync(new URL("audit.required", import.meta.url), "utf8").split("\n").map(l => l.split(" ")[0]));
  const missing = [];
  for (const [spec, { theorem, rust, signatures, anchors }] of Object.entries(refinements)) {
    if (!required.has(theorem)) missing.push(`Refinement ${spec}: ${theorem} is not in audit.required`);
    const raw = readFileSync(new URL(rust, import.meta.url), "utf8");
    const text = rustProduction(raw);
    const declarations = stripRustComments(raw);
    for (const sig of signatures) if (!declarations.includes(sig))
      missing.push(`Refinement ${spec}: signature missing in ${rust}: ${sig}`);
    for (const [fn, ordered] of Object.entries(anchors)) {
      const body = rustBody(text, fn);
      let offset = 0;
      for (const anchor of ordered) {
        const pos = body.indexOf(anchor, offset);
        if (pos < 0) missing.push(`Refinement ${spec}: anchor missing in ${rust}#${fn}: ${anchor}`);
        else offset = pos + anchor.length;
      }
    }
  }
  return missing;
}

export async function checkConsumers() {
  const ts = await import("../tools/lib/typescript.mjs");
  const root = fileURLToPath(new URL("../packages/compiler/src/", import.meta.url));
  const packages = resolve(root, "../..");
  // The macros of the library are production code beside its `src`.
  const files = readdirSync(packages).flatMap(pkg => ["src", "macros"].flatMap(part => {
    const src = resolve(packages, pkg, part);
    return existsSync(src) ? readdirSync(src, { recursive: true }).filter(f => /\.[cm]?[jt]sx?$/.test(f))
      .map(f => relative(root, resolve(src, f))) : [];
  }));
  const missing = productionEdges(ts, root, files, consumers);
  missing.push(...checkRefinements(), ...checkGcConsumers());
  if (missing.length) throw Error([...new Set(missing)].join("\n"));
}

export function productionEdges(ts, root, files, inventory) {
  const path = f => resolve(root, f);
  const { program, checker } = ts.createProgram(files.map(path), {
    noLib: true, types: [], allowJs: true, moduleResolution: ts.ModuleResolutionKind.Bundler,
  });
  const missing = [];
  // Resolve symbols across namespace imports, aliases and re-export barrels.
  // References alone must be reviewed, but only a call satisfies a required edge.
  const calls = new Set();
  function consumed(call, edge) {
    let expr = call;
    while (ts.isParenthesizedExpression(expr.parent) || ts.isAsExpression(expr.parent) ||
           ts.isNonNullExpression(expr.parent) || ts.isSatisfiesExpression(expr.parent)) expr = expr.parent;
    const p = expr.parent;
    if (ts.isVoidExpression(p) || ts.isExpressionStatement(p) ||
        (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.CommaToken && p.left === expr)) {
      missing.push("Discarded production result: " + edge);
      return false;
    }
    // `const _ = f()`: a binding nothing reads discards the result as a statement does.
    if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) &&
        !p.parent.parent.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
      let read = false;
      (function find(node) {
        if (ts.isIdentifier(node) && node !== p.name && node.text === p.name.text) read = true;
        else node.forEachChild(find);
      })(p.getSourceFile());
      if (!read) {
        missing.push("Discarded production result: " + edge);
        return false;
      }
    }
    function literal(arg) {
      let a = arg;
      while (ts.isParenthesizedExpression(a) || ts.isAsExpression(a) || ts.isSatisfiesExpression(a) ||
             ts.isNonNullExpression(a) || ts.isTypeAssertion(a)) a = a.expression;
      return ts.isLiteralExpression(a) || [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword,
        ts.SyntaxKind.NullKeyword].includes(a.kind) || (ts.isPrefixUnaryExpression(a) && literal(a.operand));
    }
    if (call.arguments.filter(literal).length * 2 > call.arguments.length) {
      missing.push("Majority literal arguments: " + edge);
      return false;
    }
    return true;
  }
  const typeOnly = declaration => {
    for (let n = declaration.resolve(); n && !ts.isSourceFile(n); n = n.parent)
      if (n.isTypeOnly || n.phaseModifier === ts.SyntaxKind.TypeKeyword) return true;
    return false;
  };
  const isTypeOnlyNode = node => {
    for (let n = node; n && !ts.isSourceFile(n); n = n.parent) {
      if ((ts.isImportClause(n) || ts.isImportSpecifier(n) || ts.isExportDeclaration(n) || ts.isExportSpecifier(n) || ts.isImportEqualsDeclaration(n)) &&
          (n.isTypeOnly || n.phaseModifier === ts.SyntaxKind.TypeKeyword)) return true;
      if (ts.isTypeNode?.(n) || ts.isTypeQueryNode?.(n) || ts.isInterfaceDeclaration?.(n) || ts.isTypeAliasDeclaration?.(n)) return true;
    }
    return false;
  };
  const isImportBinding = node => {
    for (let n = node; n && !ts.isSourceFile(n); n = n.parent) {
      if (ts.isImportDeclaration(n) || ts.isImportEqualsDeclaration(n)) return true;
    }
    return false;
  };
  const aliased = new Map();
  for (const file of files) {
    const source = program.getSourceFile(path(file));
    const nodes = [];
    const starExports = [];
    function visit(node) {
      if (ts.isExportDeclaration(node) && !node.isTypeOnly && !node.exportClause && node.moduleSpecifier) starExports.push(node.moduleSpecifier);
      if (ts.isIdentifier(node) || (ts.isStringLiteral(node) && ts.isElementAccessExpression(node.parent))) nodes.push(node);
      node.forEachChild(visit);
    }
    visit(source);
    for (const spec of starExports) {
      const modSym = checker.getSymbolAtLocation(spec);
      const owner = modSym?.valueDeclaration?.resolve?.().getSourceFile().fileName;
      if (!owner || owner === source.fileName) continue;
      const module = relative(root, owner);
      if (Object.hasOwn(inventory, module)) missing.push("Unregistered production re-export: " + file + " -> " + module + "#*");
    }
    // One request to the checker process per file, not per name.
    for (const [i, direct] of checker.getSymbolAtLocation(nodes).entries()) {
      const node = nodes[i];
      let symbol = direct;
      if (symbol?.flags & ts.SymbolFlags.Alias) {
        if (!aliased.has(symbol)) aliased.set(symbol, checker.getAliasedSymbol(symbol));
        symbol = aliased.get(symbol);
      }
      const decl = symbol?.valueDeclaration;
      if (!decl || !ts.isFunctionDeclaration(decl)) continue;
      const owner = decl.resolve().getSourceFile().fileName;
      const module = relative(root, owner);
      if (owner === source.fileName || !Object.hasOwn(inventory, module)) continue;
      const name = symbol.name;
      const edge = file + " -> " + module + "#" + name;
      if (inventory[module].internal?.split(" ").includes(name) ||
          !inventory[module][file]?.split(" ").includes(name))
        missing.push("Unregistered production reference: " + edge);
      if (isTypeOnlyNode(node) || isImportBinding(node)) continue;
      if (ts.isExportSpecifier(node.parent) || ts.isExportAssignment(node.parent)) {
        missing.push("Unregistered production re-export: " + edge);
        continue;
      }
      const target = (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) ||
        ts.isElementAccessExpression(node.parent) ? node.parent : node;
      const binding = ts.isIdentifier(target) ? target : target.expression;
      if (checker.getSymbolAtLocation(binding)?.declarations.some(typeOnly)) continue;
      if (ts.isCallExpression(target.parent) && target.parent.expression === target) {
        if (consumed(target.parent, edge)) calls.add(edge);
      } else {
        missing.push("Unreviewed function value reference: " + edge);
      }
    }
  }
  for (const [module, sites] of Object.entries(inventory)) {
    const source = program.getSourceFile(path(module));
    const names = new Set(checker.getExportsOfModule(checker.getSymbolAtLocation(source))
      .filter(s => s.flags & ts.SymbolFlags.Function).map(s => s.name));
    const reviewed = new Set(Object.keys(sites).filter(k => k !== "private").flatMap(k => sites[k].split(" ")));
    if (!names.isSubsetOf(reviewed) || !reviewed.isSubsetOf(names))
      throw Error(`Unreviewed function inventory in ${module}: ${[...names.symmetricDifference(reviewed)]}`);
    for (const [site, required] of Object.entries(sites)) {
      const local = ["private", "internal"].includes(site);
      const found = new Set();
      function visit(node) {
        if (ts.isCallExpression(node)) {
          const target = ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "flatMap"
            ? node.arguments[0] : node.expression;
          const decl = target && checker.getSymbolAtLocation(target)?.valueDeclaration?.resolve();
          if (decl && ts.isFunctionDeclaration(decl) && decl.getSourceFile().fileName === source.fileName &&
              required.split(" ").includes(decl.name.text) && consumed(node, module + "#" + decl.name.text))
            found.add(decl.name.text);
        }
        node.forEachChild(visit);
      }
      if (local) visit(source);
      for (const name of required.split(" ")) {
        const edge = site + " -> " + module + "#" + name;
        if (!(local ? found.has(name) : calls.has(edge))) missing.push("Missing production call: " + edge);
      }
    }
  }
  return missing;
}

if (import.meta.main) await checkConsumers();
