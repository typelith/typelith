// @typelith/compiler/fe frozen base contract types (shared without cycles by the host / diag / spec / the checker modules; no mutable runtime state)

import type { CompilerCacheVersion, DefKey, ModuleKey, Sha256Hex } from "../hir/ids.ts";

/** "macro": a file that runs in the compiler. The program sees what it exports, as declarations without code. */
export type FileRole = "user" | "std" | "platform" | "lib" | "macro";

export interface ReadonlyFileSystem {
  missing?(path: string): void;
  /** `specifier`, a package import of `from`, found the file `target`; `mapped`: the config's `paths` or `baseUrl` may have. */
  resolvedPackage?(from: string, specifier: string, target: string, mapped: boolean): void;
  readFileBytes(path: string): Uint8Array | undefined;
  readFileUtf8(path: string): string | undefined;
  fileExists(path: string): boolean;
  directoryExists(path: string): boolean;
  realpath(path: string): string;
}

export interface RawDiag {
  readonly code: string;       // e.g. "TS2322", "TSS1001", "TSS0013"
  readonly message: string;
  readonly file: string;       // display path
  readonly utf8Pos: number;    // start offset in UTF-8 bytes of the source
  readonly utf8End: number;    // end offset in UTF-8 bytes of the source
  /** Default is error; "warning" (ctx.reportWarning of a macro, code TSS0018) does not stop compilation. */
  readonly severity?: "warning" | undefined;
}

export interface FrontendDiag extends RawDiag {
  readonly line: number;       // 1-based line
  readonly col: number;        // 1-based column in UTF-8 characters (code points)
}

export interface FileChange {
  readonly path: string;
  readonly kind: "update" | "delete";
}

/**
 * Version salt of the compiler HIR layer (part of HirCacheKey): bump it or inject a build hash when the hir schema, the type encoding or
 * a desugaring pass of fe changes, so that old HIR cache entries expire.
 */
export const COMPILER_HIR_VERSION = "ltre-3.0-fe-v2" as CompilerCacheVersion;

/** Envelope of a module's HIR (hirEnvelopeOf / hirEnvelopeCurrent in fe/session-graph.ts): program facts beyond its dependencies that lowering used. */
export interface HirMetadata {
  readonly warnings: readonly FrontendDiag[];
  /** std modules the HIR binds (no import edge) and their effective declHash */
  readonly stdDeps: readonly (readonly [ModuleKey, Sha256Hex])[];
  /** lib classes in this module's TIR type table → std implementation classes at assembly */
  readonly libAliases: readonly (readonly [DefKey, DefKey])[];
  /** When TIR has a Worker call site, the program's whole Worker entry table (target module → entry number); empty without one */
  readonly workerEntries: readonly (readonly [ModuleKey, number])[];
}
