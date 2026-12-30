// LLVM IR reader and counters for tools/lapis/lapis-ir-audit.mjs.
//
// Ownership comes only from what the compiler itself writes into each unit, never from symbol-name prefixes
// (never recognize by name prefix):
//   - a module unit's `source_filename` is its ModuleKey, and the unit file is `sym.moduleUnit(moduleKey)`.ll
//     (emit/ir/m5-mangle.ts); its `!DIFile` (emit/debug/m5-debug.ts) must name the same module. All three are cross-checked.
//   - a support unit (program root parts, lith_support, thunks) is any unit whose file is not `sym.moduleUnit` of its
//     `source_filename`; the props tables are the units PROG_ROOT_UNITS names `prog_props_get` / `prog_props_set`
//     (emit/runtime/m5-program-units.ts); each function they define is matched to `sym.prop(get|has|set, <name>)` over the property
//     names the unit carries, so pget / phas / pset are exact mangler equalities.
//   - a function's source is its `!dbg` DISubprogram: `name` is the declaration path of its DefKey (m5-debug.ts), the
//     DefKey is `<unit ModuleKey>#<name>` (hir/ids.ts makeDefKey). Callees resolve through the defining unit's
//     DISubprogram, so "calls to std:src/values/object.ts#__rt_copyDataProperties" is a DefKey equality, not a name match.
//   - a class's type id is the `lith_tyid.<hash>` constant the program root defines for `sym.tyid(<class DefKey>)`.
//   - runtime entries (`lithrt_*`) and fixed emitter helpers (`CG_CALL`) are compared by exact symbol equality.
//   - tuple guard chains are the blocks emit/functions/m5-type-check.ts `tuplePredicate` branches out of to its `tuple.fail`
//     label; alloc.stack objects are allocas initialised with STACK_SENTINEL (emit/functions/m5-function.ts allocStack).
import { sym, CG_CALL } from "../../packages/compiler/src/emit/ir/m5-mangle.ts";
import { PROG_ROOT_UNITS } from "../../packages/compiler/src/emit/runtime/m5-program-units.ts";
import { STACK_SENTINEL, HF_STATIC } from "../../packages/compiler/src/emit/ir/m5-abi.gen.ts";

export const PROPS_GET_UNIT = "prog_props_get";
export const PROPS_SET_UNIT = "prog_props_set";
for (const u of [PROPS_GET_UNIT, PROPS_SET_UNIT]) {
  if (!PROG_ROOT_UNITS.includes(u)) throw new Error(`lapis-ir-audit: emitter no longer has support unit ${u} (m5-program-units.ts PROG_ROOT_UNITS); update the audit`);
}

/** Runtime entries counted by exact symbol (crates/lith-abi entry names). */
export const RT = {
  strEq: "lithrt_string_equals",
  strictEq: "lithrt_value_strict_equals",
  slotNew: "lithrt_slot_new",
  gcAlloc: "lithrt_gc_alloc",
  indexOf: "lithrt_string_index_of",
};
export const CG = { call: CG_CALL };
export { STACK_SENTINEL, HF_STATIC };

/** The metric columns, in report order. */
export const METRICS = ["lines", "pget", "pset", "phas", "cdp", "strEq", "strictEq", "slotNew", "gcAlloc", "cgCall",
  "tupleChains", "tupleChecks", "elementView", "allocas", "stackObjects"];

const NAME = String.raw`(?:"(?:[^"\\]|\\.)*"|[-A-Za-z$._0-9]+)`;
const CALLEE = new RegExp(String.raw`([@%]${NAME})\(`);
const LABEL = new RegExp(String.raw`^(${NAME}):`);
const DEFINE = new RegExp(String.raw`^define\b.*?@(${NAME})\(`);
const DBG = /!dbg !(\d+)\s*\{\s*$/;

/** Undo llStr (emit/ir/m5-mangle.ts): `\XX` hex bytes, as WTF-8. */
export function decodeLlName(raw) {
  const s = raw.startsWith('"') ? raw.slice(1, -1) : raw;
  if (!s.includes("\\")) return s;
  const bytes = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\") { bytes.push(parseInt(s.slice(i + 1, i + 3), 16)); i += 2; } else bytes.push(s.charCodeAt(i));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function field(text, key) {
  const m = new RegExp(String.raw`\b${key}: ("(?:[^"\\]|\\.)*"|![0-9]+|[^,)]+)`).exec(text);
  if (!m) return undefined;
  return m[1].startsWith('"') ? decodeLlName(m[1]) : m[1];
}

function splitArgs(s) {
  const out = [];
  let depth = 0, start = 0, quote = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) { if (c === "\\") i++; else if (c === '"') quote = false; continue; }
    if (c === '"') quote = true;
    else if (c === "(" || c === "[" || c === "{" || c === "<") depth++;
    else if (c === ")" || c === "]" || c === "}" || c === ">") { if (depth === 0) { out.push(s.slice(start, i).trim()); return out; } depth--; }
    else if (c === "," && depth === 0) { out.push(s.slice(start, i).trim()); start = i + 1; }
  }
  out.push(s.slice(start).trim());
  return out;
}

/** The label base: `tuple.fail.248` → `tuple.fail` (CodeGen.newLabel appends `.<n>`). */
export function labelBase(label) {
  const m = /^(.*)\.\d+$/.exec(label);
  return m ? m[1] : label;
}

function newFn(linkage, dbg) {
  return { linkage, dbg, lines: 0, calls: new Map(), allocTyids: [], allocas: 0, stackTyids: [], tupleChains: new Map() };
}

/**
 * Parse one `.ll` unit. Returns the unit's identity and raw per-function facts (callee symbols, alloc type ids,
 * tuple chains, stack objects); resolution against the whole program happens in `resolveProgram`.
 */
export function parseUnit(fileName, text) {
  const lines = text.split("\n");
  const unit = {
    file: fileName, sourceFilename: undefined, difiles: new Map(), subprograms: new Map(), functions: [],
    defined: new Set(), tyidConstants: new Map(), cstrings: [], lines: text.endsWith("\n") ? lines.length - 1 : lines.length,
  };
  let fn, blockStrictEq = 0, allocaNames, pendingStack;
  const endBlock = (terminator) => {
    if (!fn) return;
    const m = /^br i1 [^,]+, label %(\S+), label %(\S+)$/.exec(terminator ?? "");
    if (m) {
      const fail = decodeLlName(m[2].replace(/,$/, ""));
      if (labelBase(fail) === "tuple.fail") {
        const chain = fn.tupleChains.get(fail) ?? { checks: 0 };
        chain.checks += blockStrictEq;
        fn.tupleChains.set(fail, chain);
      }
    }
    blockStrictEq = 0;
  };
  for (const line of lines) {
    if (fn === undefined) {
      if (line.startsWith("source_filename = ")) unit.sourceFilename = decodeLlName(line.slice("source_filename = ".length).trim());
      else if (line.startsWith("define")) {
        const d = DEFINE.exec(line);
        if (!d) throw new Error(`${fileName}: unparsed define: ${line.slice(0, 120)}`);
        const linkage = decodeLlName(d[1]);
        const dbg = DBG.exec(line);
        fn = newFn(linkage, dbg ? Number(dbg[1]) : undefined);
        unit.defined.add(linkage);
        allocaNames = new Set(); pendingStack = undefined;
        if (!line.trimEnd().endsWith("{")) throw new Error(`${fileName}: define without body brace: ${line.slice(0, 120)}`);
      } else if (line.startsWith("!")) {
        const m = /^!(\d+) = (?:distinct )?!(DIFile|DISubprogram)\((.*)\)\s*$/.exec(line);
        if (m && m[2] === "DIFile") unit.difiles.set(Number(m[1]), { filename: field(m[3], "filename"), directory: field(m[3], "directory") });
        else if (m) unit.subprograms.set(Number(m[1]), { name: field(m[3], "name"), linkage: field(m[3], "linkageName"), file: Number(field(m[3], "file")?.slice(1)) });
      } else if (line.startsWith("@")) {
        const m = new RegExp(String.raw`^@(${NAME}) = [^=]*\bconstant i32 (-?\d+)\s*(?:,|$)`).exec(line);
        if (m) unit.tyidConstants.set(decodeLlName(m[1]), Number(m[2]));
        for (const c of line.matchAll(/\bc("(?:[^"\\]|\\.)*")/g)) unit.cstrings.push(decodeLlName(c[1]));
      }
      continue;
    }
    if (line === "}") { endBlock(undefined); unit.functions.push(fn); fn = undefined; continue; }
    fn.lines++;
    const label = LABEL.exec(line);
    if (label) { blockStrictEq = 0; continue; }
    const t = line.trim();
    if (t.startsWith("br ") || t.startsWith("ret ") || t === "ret void" || t.startsWith("switch ") || t === "unreachable") { endBlock(t); continue; }
    const assign = /^(%[-A-Za-z$._0-9]+) = (.*)$/.exec(t);
    const body = assign ? assign[2] : t;
    if (body.startsWith("alloca ")) { fn.allocas++; allocaNames.add(assign?.[1]); continue; }
    if (body.startsWith("store i32 ")) {
      const s = /^store i32 (-?\d+), ptr (%[-A-Za-z$._0-9]+)/.exec(body);
      if (s && Number(s[1]) === STACK_SENTINEL && allocaNames.has(s[2])) { pendingStack = s[2]; fn.stackTyids.push(null); }
      continue;
    }
    if (pendingStack !== undefined && body.startsWith("or i32 ")) {
      const o = /^or i32 (-?\d+), (-?\d+)$/.exec(body);
      if (o && Number(o[2]) === HF_STATIC) { fn.stackTyids[fn.stackTyids.length - 1] = Number(o[1]); pendingStack = undefined; }
      continue;
    }
    const call = /^(?:(?:tail|musttail|notail) )?(?:call|invoke) /.exec(body);
    if (!call) continue;
    const rest = body.slice(call[0].length);
    const c = CALLEE.exec(rest);
    if (!c || !c[1].startsWith("@")) { bump(fn.calls, "%indirect"); continue; }
    const callee = decodeLlName(c[1].slice(1));
    bump(fn.calls, callee);
    if (callee === RT.strictEq || callee === RT.strEq) blockStrictEq++;
    if (callee === RT.gcAlloc || callee === RT.slotNew) {
      const args = splitArgs(rest.slice(c.index + c[0].length));
      const ty = /^i32 (-?\d+)$/.exec(args[1] ?? "");
      fn.allocTyids.push(ty ? Number(ty[1]) : null);
    }
  }
  if (fn !== undefined) throw new Error(`${fileName}: unterminated function ${fn.linkage}`);
  return unit;
}

function bump(map, key, n = 1) { map.set(key, (map.get(key) ?? 0) + n); }

/** A DefKey from a ModuleKey and a declaration path (hir/ids.ts makeDefKey). */
export const defKey = (moduleKey, declPath) => `${moduleKey}#${declPath}`;
/** hir/ids.ts splitModuleKey. */
export function splitModuleKey(key) {
  const i = key.indexOf(":");
  return i < 0 ? { pkg: "", relPath: key } : { pkg: key.slice(0, i), relPath: key.slice(i + 1) };
}

/**
 * Join the units into one program: classify module vs support units (cross-checked identity), map every defined
 * linkage to its DefKey, and resolve type ids. Throws on any identity disagreement.
 */
export function resolveProgram(units) {
  const modules = [], support = new Map(), owner = new Map(), byKey = new Map(), tyids = new Map();
  for (const u of units) {
    for (const [k, v] of u.tyidConstants) tyids.set(k, v);
    const isModule = u.sourceFilename !== undefined && `${sym.moduleUnit(u.sourceFilename)}.ll` === u.file;
    if (!isModule) {
      // Support units are named by the driver's `<unit name>.ll` (build.ts emit ll); a stray mod_* file is an error.
      const name = u.file.slice(0, -".ll".length);
      if (u.subprograms.size > 0) throw new Error(`${u.file}: has debug subprograms but is not sym.moduleUnit(${u.sourceFilename})`);
      if (support.has(name)) throw new Error(`two support units named ${name}`);
      u.supportName = name;
      support.set(name, u);
      continue;
    }
    u.moduleKey = u.sourceFilename;
    const { pkg, relPath } = splitModuleKey(u.moduleKey);
    u.pkg = pkg;
    // The first is the unit's own; the others are of functions that were copied from there.
    const files = [...u.difiles.values()];
    if (files.length > 0) {
      const f = files[0];
      if (f.filename !== relPath || f.directory !== (pkg === "" ? "." : pkg)) {
        throw new Error(`${u.file}: DIFile ${JSON.stringify(f)} disagrees with source_filename ${u.moduleKey}`);
      }
    }
    u.hasDebug = files.length > 0;
    modules.push(u);
    for (const sp of u.subprograms.values()) {
      if (sp.linkage === undefined || sp.name === undefined) continue;
      const key = defKey(u.moduleKey, sp.name);
      owner.set(sp.linkage, { moduleKey: u.moduleKey, declPath: sp.name, defKey: key });
    }
  }
  for (const u of modules) {
    for (const f of u.functions) {
      const sp = f.dbg !== undefined ? u.subprograms.get(f.dbg) : undefined;
      if (sp !== undefined && sp.linkage !== f.linkage) throw new Error(`${u.file}: ${f.linkage} has !dbg of ${sp.linkage}`);
      f.declPath = sp?.name;
      f.defKey = sp ? defKey(u.moduleKey, sp.name) : undefined;
      if (f.defKey !== undefined) { if (!byKey.has(f.defKey)) byKey.set(f.defKey, []); byKey.get(f.defKey).push(f); }
    }
  }
  // Property-table entries: every function the props units define must be `sym.prop(kind, name)` for a property name
  // whose string the unit carries (m5-program-units.ts emits the name as a lith_str constant next to its entry).
  const propKind = new Map(), unclassified = [];
  for (const [unitName, kinds] of [[PROPS_GET_UNIT, ["get", "has"]], [PROPS_SET_UNIT, ["set"]]]) {
    const u = support.get(unitName);
    if (u === undefined) continue;
    const expect = new Map();
    for (const name of u.cstrings) for (const kind of kinds) expect.set(sym.prop(kind, name), kind);
    for (const linkage of u.defined) {
      const kind = expect.get(linkage);
      if (kind === undefined) unclassified.push(`${unitName}:${linkage}`); else propKind.set(linkage, kind);
    }
  }
  return {
    modules, support, owner, byKey, tyids, propKind, unclassifiedProps: unclassified,
    /** The program's type id of a class DefKey, or undefined when the program has no such class. */
    tyidOf: (classDefKey) => tyids.get(sym.tyid(classDefKey)),
  };
}

/**
 * Count the metrics for one function. `ctx` = resolveProgram result plus the audit's watched DefKeys:
 * { cdpKey, elementViewTyid }.
 */
export function functionMetrics(f, ctx) {
  const m = Object.fromEntries(METRICS.map(k => [k, 0]));
  m.lines = f.lines;
  for (const [callee, n] of f.calls) {
    const kind = ctx.propKind.get(callee);
    if (kind === "get") m.pget += n;
    else if (kind === "set") m.pset += n;
    else if (kind === "has") m.phas += n;
    else if (callee === RT.strEq) m.strEq += n;
    else if (callee === RT.strictEq) m.strictEq += n;
    else if (callee === RT.slotNew) m.slotNew += n;
    else if (callee === RT.gcAlloc) m.gcAlloc += n;
    else if (callee === CG.call) m.cgCall += n;
    else if (ctx.cdpKey !== undefined && ctx.owner.get(callee)?.defKey === ctx.cdpKey) m.cdp += n;
  }
  m.tupleChains = f.tupleChains.size;
  for (const c of f.tupleChains.values()) m.tupleChecks += c.checks;
  const ev = ctx.elementViewTyid;
  if (ev !== undefined) m.elementView = f.allocTyids.filter(t => t === ev).length + f.stackTyids.filter(t => t === ev).length;
  m.allocas = f.allocas;
  m.stackObjects = f.stackTyids.length;
  return m;
}

/** Calls in `f` whose callee resolves to one of `defKeys` (exact DefKey equality through the callee's DISubprogram). */
export function callsTo(f, ctx, match) {
  let n = 0;
  for (const [callee, k] of f.calls) {
    const o = ctx.owner.get(callee);
    if (o !== undefined && match(o)) n += k;
  }
  return n;
}

export function addInto(total, m) {
  for (const k of METRICS) total[k] = (total[k] ?? 0) + m[k];
  return total;
}

export const zeroMetrics = () => Object.fromEntries(METRICS.map(k => [k, 0]));
