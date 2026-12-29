// Source files and diagnostics of the generator: every problem is reported as `file:line:column: severity: message` with the
// file relative to the project root.

import { readFileSync } from "lith:fs";
import { relative } from "../platform/paths.js";

/** Project-relative path with `/` separators. */
export function relPath(root: string, file: string): string {
  const r = relative(root, file);
  return r === "" ? "." : r;
}

export interface Loc {
  readonly line: number;
  readonly column: number;
}

/** A text file with offsets → line / column (1-based; columns count UTF-16 units). Newlines are normalised to LF. */
export class SourceFile {
  readonly path: string;
  readonly rel: string;
  readonly text: string;
  readonly lineStarts: number[];

  constructor(path: string, rel: string, text: string) {
    this.path = path;
    this.rel = rel;
    this.text = text.replace(/\r\n?/g, "\n");
    this.lineStarts = [0];
    for (let i = 0; i < this.text.length; i++) if (this.text.charCodeAt(i) === 10) this.lineStarts.push(i + 1);
  }

  static read(path: string, root: string): SourceFile {
    return new SourceFile(path, relPath(root, path), readFileSync(path, "utf8"));
  }

  /** `{ line, column }` of `offset`. */
  loc(offset: number): Loc {
    let lo = 0;
    let hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((this.lineStarts[mid] ?? 0) <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: offset - (this.lineStarts[lo] ?? 0) + 1 };
  }
}

export type Severity = "error" | "warning";

export interface Diagnostic {
  /** Relative to the project root, `/`-separated. */
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly message: string;
  readonly severity: Severity;
}

/** Where a diagnostic points: a source file (with an offset), or a path (line 1, column 1). */
export type DiagSource = SourceFile | string;

/** Collects diagnostics. */
export class Diagnostics {
  readonly list: Diagnostic[] = [];

  /** An error at `offset` of `src`, or at line 1 column 1 of a path when `src` is a string. */
  error(src: DiagSource, offset: number, message: string): void {
    this.#add(src, offset, message, "error");
  }

  warn(src: DiagSource, offset: number, message: string): void {
    this.#add(src, offset, message, "warning");
  }

  #add(src: DiagSource, offset: number, message: string, severity: Severity): void {
    if (typeof src === "string") {
      this.list.push({ file: src, line: 1, column: 1, message, severity });
      return;
    }
    const at = src.loc(Math.max(0, offset));
    this.list.push({ file: src.rel, line: at.line, column: at.column, message, severity });
  }

  errorCount(): number {
    let n = 0;
    for (const d of this.list) if (d.severity === "error") n++;
    return n;
  }
}

/** `file:line:column: severity: message` lines. */
export function formatDiagnostics(list: readonly Diagnostic[]): string {
  return list.map((d) => `${d.file}:${d.line}:${d.column}: ${d.severity}: ${d.message}`).join("\n");
}

/** The generator failed: `diagnostics` says where. */
export class DbGenError extends Error {
  readonly diagnostics: readonly Diagnostic[];

  constructor(diagnostics: readonly Diagnostic[]) {
    let errors = 0;
    for (const d of diagnostics) if (d.severity === "error") errors++;
    super(`@typelith/db: ${errors} error${errors === 1 ? "" : "s"} in the database sources\n${formatDiagnostics(diagnostics)}`);
    this.name = "DbGenError";
    this.diagnostics = diagnostics;
  }
}
