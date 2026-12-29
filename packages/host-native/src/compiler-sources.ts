// Never use an adjacent stamp from another executable for shared tier0 keys.
import { parseStamp } from "../../compiler/src/driver/project/host-support.ts";

export interface CompilerSources { feSource: string; llvmSource: string }

export function compilerSources(self: string, text: string | undefined): CompilerSources {
  if (text !== undefined) {
    const fields = parseStamp(text);
    const fe = fields["feSource"];
    const llvm = fields["llvmSource"];
    // nativeBuildInputs stamps the full host source fingerprint alongside both groups.
    if (/^[0-9a-f]{64}$/.test(fields["sources"] ?? "") && fields["version"] === "2" && fields["sha256"] === self
        && fe !== undefined && llvm !== undefined
        && /^[0-9a-f]{64}$/.test(fe) && /^[0-9a-f]{64}$/.test(llvm)) return { feSource: fe, llvmSource: llvm };
  }
  return { feSource: self, llvmSource: self };
}
