import type { Llvm } from "../codegen/backend.ts";
import type { EmittedUnit } from "../../emit/ir/m5-unit.ts";
import { Sha256 } from "../../hir/shared/hash.ts";
import { hashParts } from "../cache/keys.ts";
import type { Tier0Store } from "../cache/store.ts";
import { archiveManifest, objectSection, type InlineMember } from "./archive.ts";
import type { MachineSpec } from "../codegen/llvm-task.ts";

export interface InlineBitcode {
  readonly hash: string;
  readonly members: readonly Uint8Array[];
}

interface Extraction {
  readonly bytes: Uint8Array;
  /** Names the extracted functions need from further members. */
  readonly dependencies: readonly string[];
}

interface Extracted extends Extraction {
  readonly digest: string;
}

/** As an entry of the cache: the names, NUL-terminated, an empty one after the last, then the bitcode. */
function encodeExtraction({ bytes, dependencies }: Extraction): Uint8Array {
  const names = new TextEncoder().encode(dependencies.map(name => name + "\0").join("") + "\0");
  const out = new Uint8Array(names.length + bytes.length);
  out.set(names);
  out.set(bytes, names.length);
  return out;
}

function decodeExtraction(data: Uint8Array): Extraction {
  const decoder = new TextDecoder();
  const dependencies: string[] = [];
  let at = 0;
  for (let end = data.indexOf(0); end > at; end = data.indexOf(0, at)) {
    dependencies.push(decoder.decode(data.subarray(at, end)));
    at = end + 1;
  }
  return { bytes: data.subarray(at + 1), dependencies };
}

/** Where extractions are kept between builds. `version` names the LLVM that wrote them. */
export interface BitcodeCache {
  readonly store: Tier0Store;
  readonly version: string;
}

type Unit = Pick<EmittedUnit, "symbols">;

/** Build once per archive. Extract each member on first use, keeping the
 * manifest's complete group so other units cannot change its bitcode. */
export class InlineArchive {
  private readonly index = new Map<string, InlineMember>();
  private readonly extracted = new Map<InlineMember, Extracted>();
  private readonly llvm: Llvm;
  private readonly spec: MachineSpec;
  private readonly cache: BitcodeCache | undefined;

  constructor(llvm: Llvm, archive: Uint8Array | readonly InlineMember[], spec: MachineSpec, cache?: BitcodeCache) {
    this.llvm = llvm;
    this.spec = spec;
    this.cache = cache;
    const scanned: InlineMember[] = [];
    if (archive instanceof Uint8Array) archiveManifest(archive, "liblith.a", scanned);
    for (const member of archive instanceof Uint8Array ? scanned : archive) {
      for (const name of member.symbols) this.index.set(name, member);
    }
  }

  private extract(member: InlineMember): Extracted {
    const cached = this.extracted.get(member);
    if (cached) return cached;
    const item = this.cache ? this.kept(this.cache, member) : this.compute(member);
    const result = { ...item, digest: new Sha256().updateBytes(item.bytes).digestHex() };
    this.extracted.set(member, result);
    return result;
  }

  /** The key holds all that `compute` reads: the member, the symbols asked of it, the machine and the LLVM. */
  private kept({ store, version }: BitcodeCache, member: InlineMember): Extraction {
    const { triple, cpu, features, level } = this.spec;
    const data = new Sha256().updateBytes(member.data).digestHex();
    const key = hashParts("bitcode", [version, triple, cpu, features, String(level), data, ...member.symbols]);
    return decodeExtraction(store.through("bitcode", key, () => `bitcode of ${member.name}`, () => encodeExtraction(this.compute(member))));
  }

  private compute(member: InlineMember): Extraction {
    const source = objectSection(member.data, "__LLVM", "__bitcode") ?? objectSection(member.data, "", ".llvmbc");
    if (!source?.length) throw new Error(`${member.name}: inline manifest has no embedded bitcode`);
    const machine = this.llvm.targetMachine(this.spec);
    try {
      const module = this.llvm.parse(source, member.name, true);
      try {
        const dependencies: string[] = [];
        const bytes = module.extractInlinable(new Set(member.symbols), machine, dependencies);
        return { bytes, dependencies };
      } finally {
        module.dispose();
      }
    } finally {
      machine.dispose();
    }
  }

  select(units: readonly Unit[]): InlineBitcode {
    const pending = new Set<InlineMember>();
    const add = (name: string): void => {
      const member = this.index.get(name);
      if (member) pending.add(member);
    };
    for (const { symbols } of units) {
      symbols.requiredRtEntries.forEach(add);
      symbols.referencedExternals?.forEach(add);
    }
    const members: Uint8Array[] = [];
    const hash = new Sha256();
    // Set iteration includes newly discovered dependencies and breaks cycles.
    for (const member of pending) {
      const item = this.extract(member);
      members.push(item.bytes);
      hash.updateUtf8(item.digest);
      item.dependencies.forEach(add);
    }
    // A unit that references no inlinable entry links no bitcode and is cached under fastpath "none"
    return { members, hash: members.length ? hash.digestHex() : "none" };
  }
}
