import type { Llvm } from "../codegen/backend.ts";
import type { EmittedUnit } from "../../emit/ir/m5-unit.ts";
import { Sha256 } from "../../hir/shared/hash.ts";
import { archiveManifest, objectSection, type InlineMember } from "./archive.ts";
import type { MachineSpec } from "../codegen/llvm-task.ts";

export interface InlineBitcode {
  readonly hash: string;
  readonly members: readonly Uint8Array[];
}

interface Extracted {
  readonly bytes: Uint8Array;
  readonly digest: string;
  readonly dependencies: readonly string[];
}

type Unit = Pick<EmittedUnit, "symbols">;

/** Build once per archive. Extract each member on first use, keeping the
 * manifest's complete group so other units cannot change its bitcode. */
export class InlineArchive {
  private readonly index = new Map<string, InlineMember>();
  private readonly extracted = new Map<InlineMember, Extracted>();
  private readonly llvm: Llvm;
  private readonly spec: MachineSpec;

  constructor(llvm: Llvm, archive: Uint8Array | readonly InlineMember[], spec: MachineSpec) {
    this.llvm = llvm;
    this.spec = spec;
    const scanned: InlineMember[] = [];
    if (archive instanceof Uint8Array) archiveManifest(archive, "liblith.a", scanned);
    for (const member of archive instanceof Uint8Array ? scanned : archive) {
      for (const name of member.symbols) this.index.set(name, member);
    }
  }

  private extract(member: InlineMember): Extracted {
    const cached = this.extracted.get(member);
    if (cached) return cached;
    const source = objectSection(member.data, "__LLVM", "__bitcode") ?? objectSection(member.data, "", ".llvmbc");
    if (!source?.length) throw new Error(`${member.name}: inline manifest has no embedded bitcode`);
    const machine = this.llvm.targetMachine(this.spec);
    try {
      const module = this.llvm.parse(source, member.name, true);
      try {
        const dependencies: string[] = [];
        const bytes = module.extractInlinable(new Set(member.symbols), machine, dependencies);
        const result = { bytes, digest: new Sha256().updateBytes(bytes).digestHex(), dependencies };
        this.extracted.set(member, result);
        return result;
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
