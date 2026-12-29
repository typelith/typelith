// One module through the checker in this process: its diagnostics, or its TIR with what the other modules need to know of it. A thread
// does one module at a time; several threads may work on one snapshot, each with a checker of its own.
import * as q from "lith:native:checker";
import type { ModuleKey, Sha256Hex } from "../../hir/ids.ts";
import { canonicalTir, declHashOf } from "../canonical-tir.ts";
import { end, tokenPos, type Checker, type Node } from "./checker.gen.ts";
import type { ModuleParams, RawDiag } from "./nodes.ts";
import type { EmittedTir, SnapshotRef, TirReply, TirTask } from "./protocol.ts";
import { checkSubset } from "./subset/index.ts";
import { RULES } from "./subset/rules.ts";
import { lineStarts, writeModule } from "./tir/module.ts";
import { declHash } from "./tir/surface.ts";

/** What a module may nest; the message of RULES.nesting names both */
const MAX_LEVELS = 1300, MAX_LITERALS = 128;

/** The errors of TypeScript itself */
export function typeScriptErrors(c: Checker, syntax: boolean): RawDiag[] {
  const count = q.diagnostics(c, syntax), at: number[] = [], out: RawDiag[] = [];
  for (let i = 0; i < count * 3; i++) at.push(q.outAt(c, i));
  for (let i = 0; i < count; i++) out.push({ pos: at[i * 3]!, end: at[i * 3 + 1]!, code: `TS${at[i * 3 + 2]!}`, message: q.diagnosticText(c, i) });
  return out;
}

/** The module as the writer makes it. `ltre` is on a SharedArrayBuffer. */
export function emitModule(of: SnapshotRef, module: ModuleParams): EmittedTir {
  const c = q.enter(of.session, of.snapshot, of.project, module.file, module.stdRoot) as Checker;
  let done = false;
  try {
    const out = emitWith(c, q.sourceFile(of.session, of.snapshot, of.project, module.file) as Node, module);
    done = true;
    return out;
  } finally {
    if (done) q.leave(c);
    else q.discard(c);
  }
}

function emitWith(c: Checker, file: Node, module: ModuleParams): EmittedTir {
  const sourceHash = q.sourceHash(file) as Sha256Hex, syntax = typeScriptErrors(c, true);
  if (syntax.length > 0) return { ok: false, sourceHash, diagnostics: syntax };
  // Ahead of everything that walks the tree by recursion: the checker, the rules and the writer.
  const deep = q.tooDeep(file, MAX_LEVELS, MAX_LITERALS) as Node;
  if (deep !== 0) return { ok: false, sourceHash, diagnostics: [{ pos: tokenPos(deep, file), end: end(deep), code: RULES.nesting.code, message: RULES.nesting.message }] };
  const found = [...typeScriptErrors(c, false), ...checkSubset(c, file, module)];
  if (found.length > 0) return { ok: false, sourceHash, diagnostics: found };
  const w = writeModule(c, file, module);
  if (w.u.found.length > 0) return { ok: false, sourceHash, diagnostics: w.u.found };
  return { ok: true, sourceHash, ltre: w.u.seg.encode(w.u.types.words(), lineStarts(file), true), externalDeps: [...w.externals].sort() as ModuleKey[], declHash: declHash(w) };
}

function emitTir({ of, program, module }: TirTask): EmittedTir {
  const assets = new Map((module.assets ?? []).map((a) => [a.specifier, a.uri] as const));
  const r = emitModule(of, { ...module, assets, moduleKeys: program.moduleKeys, stdRoot: program.stdRoot, macroDecorators: program.macroDecorators });
  if (!r.ok) return r;
  const seg = canonicalTir(r.ltre);
  return { ...r, ltre: seg.backing(), declHash: declHashOf(r.declHash, seg) };
}

/** A failure, a panic of the checker among them, is one of this module only. */
export function handleTirTask(task: TirTask): TirReply {
  q.takePanic();
  try { return { kind: "tir", emitted: emitTir(task) }; }
  catch (e) {
    const panic = q.takePanic();
    return { kind: "tir-error", message: `${task.module.moduleKey}: ${panic !== "" ? "panic: " + panic : e instanceof Error ? e.message : String(e)}` };
  }
}
