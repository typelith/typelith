// How the checker of the native compiler answers another process: the tests and tools of this checkout that run the front end from
// source in Node (tools/lib/checker.mjs). Internal: `lith` neither lists it nor promises that it stays. Both ends import this module.
//
// A frame is two little-endian u32, the length of a JSON text and that of the bytes after it, then the text and the bytes. A segment of
// an answer is a part of the bytes, 8-byte aligned.
import { allocAligned8, viewUint8, type AlignedBuffer8, type ModuleKey } from "../../hir/ids.ts";
import type { EmittedTir, SnapshotRef, TirProgram, TirReply, TirTask } from "./protocol.ts";

/** The argument that makes the native binary such a server on its standard streams. */
export const SERVE_CHECKER = "--internal-serve-checker";

interface WireTask { readonly of: SnapshotRef; readonly module: TirTask["module"] }
/** Without its `id`: that is a name for the threads of the server, which gives it. */
interface WireProgram extends Pick<TirProgram, "stdRoot"> {
  readonly moduleKeys: readonly (readonly [string, ModuleKey])[];
  readonly macroDecorators: readonly string[];
}
export type CheckerCall =
  | { readonly op: "open"; readonly cwd: string }
  | { readonly op: "request"; readonly session: number; readonly method: string; readonly params: string }
  /** The tables of a round. The tasks after it, until the next one of the session, belong to it. */
  | { readonly op: "program"; readonly session: number; readonly program: WireProgram }
  | { readonly op: "emit"; readonly session: number; readonly tasks: readonly WireTask[]; readonly costs: readonly number[] }
  | { readonly op: "close"; readonly session: number };
export type CheckerRequest = CheckerCall & { readonly id: number };

type WireEmitted = Exclude<EmittedTir, { ok: true }> | (Omit<Extract<EmittedTir, { ok: true }>, "ltre"> & { readonly at: number; readonly size: number });
export type WireReply = { readonly kind: "tir"; readonly emitted: WireEmitted } | Extract<TirReply, { kind: "tir-error" }>;
export type CheckerAnswer = { readonly id: number } & ({ readonly value: number | string | null } | { readonly replies: readonly WireReply[] } | { readonly error: string });

export const wireProgram = (p: TirProgram): WireProgram => ({ stdRoot: p.stdRoot, moduleKeys: [...p.moduleKeys], macroDecorators: [...p.macroDecorators] });
export const programOf = (w: WireProgram, id: string): TirProgram => ({ id, stdRoot: w.stdRoot, moduleKeys: new Map(w.moduleKeys), macroDecorators: new Set(w.macroDecorators) });

const align = (n: number): number => (n + 7) & ~7;

export function wireReplies(replies: readonly TirReply[]): { readonly replies: WireReply[]; readonly parts: AlignedBuffer8[] } {
  const parts: AlignedBuffer8[] = [];
  let at = 0;
  return { parts, replies: replies.map((r): WireReply => {
    if (r.kind === "tir-error" || !r.emitted.ok) return r as WireReply;
    const { ltre, ...rest } = r.emitted;
    const emitted = { ...rest, at, size: ltre.byteLength };
    parts.push(ltre);
    at = align(at + ltre.byteLength);
    return { kind: "tir", emitted };
  }) };
}

export function repliesOf(wire: readonly WireReply[], bytes: AlignedBuffer8): TirReply[] {
  return wire.map((r): TirReply => {
    if (r.kind === "tir-error" || !r.emitted.ok) return r as TirReply;
    const { at, size, ...rest } = r.emitted;
    // A segment of its own: whoever keeps one module does not keep the wave.
    const ltre = allocAligned8(size, true);
    viewUint8(ltre).set(viewUint8(bytes, at, size));
    return { kind: "tir", emitted: { ...rest, ltre } };
  });
}

/** The frame of `value` and the segments `parts` */
export function encodeFrame(value: unknown, parts: readonly AlignedBuffer8[] = []): Uint8Array {
  const text = new TextEncoder().encode(JSON.stringify(value));
  const size = parts.reduce((n, p) => align(n + p.byteLength), 0);
  const out = new Uint8Array(8 + text.length + size), head = new DataView(out.buffer);
  head.setUint32(0, text.length, true);
  head.setUint32(4, size, true);
  out.set(text, 8);
  let at = 8 + text.length;
  for (const p of parts) {
    out.set(viewUint8(p), at);
    at += align(p.byteLength);
  }
  return out;
}

/** Puts frames together from chunks that end anywhere. */
export class FrameReader {
  private readonly head = new Uint8Array(8);
  private text: Uint8Array | undefined;
  private bytes: AlignedBuffer8 = allocAligned8(0);
  private body: Uint8Array = this.head;
  private used = 0;

  /** Calls `take` for each frame that `chunk` completes. */
  push(chunk: Uint8Array, take: (value: unknown, bytes: AlignedBuffer8) => void): void {
    let at = 0;
    for (;;) {
      const n = Math.min(chunk.length - at, this.body.length - this.used);
      this.body.set(chunk.subarray(at, at + n), this.used);
      at += n;
      this.used += n;
      if (this.used < this.body.length) return;
      this.used = 0;
      if (this.body === this.head) {
        const head = new DataView(this.head.buffer);
        this.text = new Uint8Array(head.getUint32(0, true));
        this.bytes = allocAligned8(head.getUint32(4, true));
        this.body = this.text;
      } else if (this.body === this.text && this.bytes.byteLength > 0) this.body = viewUint8(this.bytes);
      else {
        const text = this.text!;
        this.body = this.head;
        this.text = undefined;
        take(JSON.parse(new TextDecoder().decode(text)), this.bytes);
      }
    }
  }
}
