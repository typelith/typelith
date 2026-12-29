import { encodeWtf8 } from "../../hir/wire/wtf8.ts";
// L5 maps dev emission inputs to an L6 object and the metadata needed by
// prog_root. No LLVM text or object bytes are copied into this index.
import { allocAligned8, viewUint8, type Sha256Hex } from "../../hir/ids.ts";
import { sha256Bytes } from "../../hir/shared/hash.ts";
import { HK_LIT_BIGINT, HK_LIT_BOOL, HK_LIT_NULL, HK_LIT_NUM, HK_LIT_STR, HK_LIT_UNDEF,
  readLitBigInt, readLitBool, readLitStr, TreeSeg, type NodeId } from "../../hir/index.ts";
import type { ProvenReceiverDemand } from "../../hir/types/receiver-demand.ts";
import type { UnitSymbolTable } from "../../emit/ir/m5-unit.ts";
import type { BuildContextWire } from "../workers/worker-tasks.ts";
import type { BackendInput } from "../pipeline.ts";
import type { MachineSpec } from "../codegen/llvm-task.ts";
import { stableJsonValue } from "../workers/macro-worker-program.ts";
import { encodeFrontendEntry, decodeFrontendEntry } from "./frontend-store.ts";
import { recordCursor, recordRows } from "./record-reader.ts";
import { hashParts } from "./keys.ts";

function appendLiteralIdentity(parts: string[], seg: TreeSeg, lit: NodeId): void {
  const kind = seg.kindOf(lit);
  parts.push(String(kind));
  switch (kind) {
    case HK_LIT_NUM: parts.push(String(seg.slotA(lit)), String(seg.slotB(lit))); break;
    case HK_LIT_BOOL: parts.push(String(readLitBool(seg, seg.at(lit, kind)))); break;
    case HK_LIT_STR: parts.push(sha256Bytes(encodeWtf8(readLitStr(seg, seg.at(lit, kind))))); break;
    case HK_LIT_BIGINT: parts.push(readLitBigInt(seg, seg.at(lit, kind)).toString(10)); break;
    case HK_LIT_NULL:
    case HK_LIT_UNDEF: break;
    default: throw new Error(`unsupported declaration literal ${kind}`);
  }
}

// ProgramView consumes LPRG plus default parameter flags and declaration
// literals across module boundaries. Include all such facts conservatively,
// even when a particular module only reads a subset.
export function moduleEnvironment(build: BuildContextWire, fe: BackendInput, version: Sha256Hex, spec: MachineSpec, pipeline: string): Sha256Hex {
  const parts = [version, pipeline, stableJsonValue(spec), sha256Bytes(viewUint8(build.program)),
    stableJsonValue(build.manifest), stableJsonValue([...(build.lang ?? [])]),
    stableJsonValue([...(build.lib ?? [])]), stableJsonValue([...(build.methodValueLang ?? [])])];
  for (const [key, seg] of fe.hirModules) {
    if (!(seg instanceof TreeSeg)) throw new Error("L5 requires sealed HIR");
    parts.push(key, String(seg.declCount));
    for (let i = 0; i < seg.declCount; i++) {
      const params = seg.declParamsOf(i);
      const lit = seg.getDecl(i).literalInit;
      if (params?.length) parts.push("params", String(i), params.map(b => seg.getBind(b).kindAndFlags).join(","));
      if (lit) {
        parts.push("literal", String(i));
        appendLiteralIdentity(parts, seg, lit);
      }
    }
    parts.push("end");
  }
  return hashParts("dev-environment", parts);
}

export function moduleKeyOf(build: BuildContextWire, env: Sha256Hex, key: string, source?: Uint8Array): Sha256Hex {
  return hashParts("dev-module", [env, key, sha256Bytes(viewUint8(build.hir.get(key)!)), source ? sha256Bytes(source) : ""]);
}

export function encodeModule(obj: Sha256Hex, s: UnitSymbolTable): Uint8Array {
  const out = [obj, s.unit];
  const rows = <T>(values: readonly T[], write: (v: T) => void): void => {
    out.push(String(values.length));
    for (const v of values) write(v);
  };
  const strings = (items: readonly string[]): void => rows(items, v => out.push(v));
  const receivers = (r?: ProvenReceiverDemand): void => {
    out.push(r?.kind ?? "");
    if (r?.kind === "Closed") strings(r.keys);
  };
  strings(s.hotSlots ?? []);
  strings(s.definedFunctions);
  strings(s.referencedExternals);
  rows(s.referencedNumberSymbols, r => out.push(r.kind, r.defKey, r.field, r.symbol));
  rows(s.dispatchTables, r => {
    out.push(r.selector, String(r.argc), r.symbol, String(r.spread));
    receivers(r.receivers);
  });
  rows(s.propTables, r => {
    out.push(r.kind, r.name, r.symbol);
    receivers(r.receivers);
  });
  rows(s.closureTypes, r => out.push(r.defKey, String(r.captures)));
  rows(s.shapes, r => {
    out.push(r.key, String(r.slotCount));
    rows(r.fields, f => out.push(f.name, String(f.slot)));
  });
  strings(s.staticClosures);
  rows(s.classValues, r => out.push(r.key, r.cls, r.factory));
  strings(s.requiredRtEntries);
  return encodeFrontendEntry(out, allocAligned8(0));
}

export function decodeModule(bytes: Uint8Array): { obj: Sha256Hex; symbols: UnitSymbolTable } {
  const { strings, seg } = decodeFrontendEntry(bytes);
  const { string: read, uint: int, count, digest, boolean, finish, invalid } = recordCursor(strings);
  if (seg.byteLength !== 0) invalid();
  const demand = (): { receivers?: ProvenReceiverDemand } => {
    const kind = read();
    if (kind === "") return {};
    if (kind === "Open") return { receivers: { kind } };
    if (kind === "Closed") return { receivers: { kind, keys: recordRows(count(1), read) } };
    return invalid();
  };
  const obj = digest();
  const symbols: UnitSymbolTable = {
    unit: read(), hotSlots: recordRows(count(1), read), definedFunctions: recordRows(count(1), read), referencedExternals: recordRows(count(1), read),
    referencedNumberSymbols: recordRows(count(4), () => ({ kind: read(), defKey: read(), field: read(), symbol: read() })),
    dispatchTables: recordRows(count(5), () => {
      const selector = read(), argc = int(), symbol = read(), spread = boolean();
      return { selector, argc, symbol, spread, ...demand() };
    }),
    propTables: recordRows(count(4), () => {
      const kind = read();
      if (kind !== "get" && kind !== "set" && kind !== "has") return invalid();
      return { kind, name: read(), symbol: read(), ...demand() };
    }),
    closureTypes: recordRows(count(2), () => ({ defKey: read(), captures: int() })),
    shapes: recordRows(count(3), () => ({ key: read(), slotCount: int(), fields: recordRows(count(2), () => ({ name: read(), slot: int() })) })),
    staticClosures: recordRows(count(1), read),
    classValues: recordRows(count(3), () => ({ key: read(), cls: read(), factory: read() })),
    requiredRtEntries: recordRows(count(1), read),
  };
  finish();
  return { obj, symbols };
}
