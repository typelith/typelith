// SPDX-License-Identifier: MIT
import * as $b from "@typelith/bindgen-runtime/bincode-le";
import { BatchSlot as $BatchSlot, Handle as $Handle, PlatformError as $PlatformError, type Reply as $Reply, type SlotRef as $SlotRef,
  type Transport as $Transport } from "@typelith/bindgen-runtime/transport";
export * from "@typelith/bindgen-runtime/transport";

/** A private module constant of this type contributes only to the build. */
export type NativeBinding = {
  readonly platform?: string;
  readonly module?: string;
  readonly kind?: "foreground" | "ui" | "gpu";
  readonly "lith:requirements": Readonly<Record<string, readonly string[]>>;
};

export function $unwrap<T>(reply: $Reply, read: ($r: $b.Reader) => T): T {
  const $r = new $b.Reader(reply.bytes, reply.attachments);
  const status = $b.readU8($r);
  if (status === 1) {
    const code = $b.readStr($r);
    throw $PlatformError.fromWire(code, $b.readStr($r));
  }
  if (status !== 0) throw new RangeError("bindgen: invalid reply status " + status);
  const v = read($r);
  $r.end();
  return v;
}
export function $ok<T>(write: ($w: $b.Writer, v: T) => void, v: T): $Reply {
  const $w = new $b.Writer();
  $b.writeU8($w, 0);
  write($w, v);
  return { bytes: $w.finish(), attachments: $w.attachments };
}
export function $fail(e: unknown): $Reply {
  const $w = new $b.Writer();
  $b.writeU8($w, 1);
  $b.writeStr($w, e instanceof $PlatformError ? e.code : "INTERNAL");
  $b.writeStr($w, e instanceof Error ? e.message : String(e));
  return { bytes: $w.finish(), attachments: $w.attachments };
}
export function $writeVoid(_w: $b.Writer, _v: void): void {}
export function $readVoid(_r: $b.Reader): void {}
export function $writeHandle($w: $b.Writer, v: $Handle): void {
  $b.writeU8($w, 0);
  $b.writeU64($w, v.handle);
}
export function $readHandle($r: $b.Reader): bigint {
  const tag = $b.readU8($r);
  if (tag !== 0) throw new RangeError("bindgen: invalid handle tag " + tag);
  return $b.readU64($r);
}

/** One installation per generated module, even when the underlying bridge is shared. */
export class BindingModule {
  private installed: $Transport | undefined;
  private readonly name: string;
  constructor(name: string) { this.name = name; }

  install(transport: $Transport): void {
    if (this.installed !== undefined) throw new $PlatformError("INTERNAL", this.name + ": a transport is already installed");
    this.installed = transport;
  }
  transport(): $Transport {
    if (this.installed === undefined) throw new $PlatformError("UNSUPPORTED_OS", this.name + ": no native transport is installed");
    return this.installed;
  }
  call<T>(method: string, $w: $b.Writer, read: ($r: $b.Reader) => T): T {
    return $unwrap(this.transport().call(method, $w.finish(), $w.attachments), read);
  }
  async callAsync<T>(method: string, $w: $b.Writer, read: ($r: $b.Reader) => T, main: boolean): Promise<T> {
    return $unwrap(await this.transport().callAsync(method, $w.finish(), $w.attachments, main), read);
  }
}

export class BindingBatch {
  private readonly $binding: BindingModule;
  /** What the diagnostics call this batch (a standalone module names its own class). */
  private readonly $name: string;
  constructor(binding: BindingModule, name = "Batch") { this.$binding = binding; this.$name = name; }
  private readonly $w = new $b.Writer();
  private readonly $reads: Array<($r: $b.Reader) => () => void> = [];
  private $main = false;
  /** The end of the last whole operation: what an operation that threw left behind it is taken back before the next one and `run`. */
  private $whole = this.$w.mark();
  private $hop = false;
  protected $open = true;
  protected $op(method: string, main: boolean): $b.Writer {
    if (!this.$open) throw new $PlatformError("INTERNAL", this.$name + ": the batch already ran");
    this.$w.rewind(this.$whole);
    this.$hop = main;
    $b.writeU8(this.$w, 1);
    $b.writeStr(this.$w, method);
    return this.$w;
  }
  protected $handle(v: $Handle | $SlotRef): void {
    if (v instanceof $Handle) { $writeHandle(this.$w, v); return; }
    if (v.owner !== this) throw new $PlatformError("INTERNAL", this.$name + ": a slot of another batch");
    $b.writeU8(this.$w, 1);
    $b.writeU32(this.$w, v.index);
  }
  protected $slot<T>(read: ($r: $b.Reader) => T): $BatchSlot<T> {
    const slot = new $BatchSlot<T>(this, this.$reads.length);
    this.$reads.push(($r) => { const v = read($r); return () => slot.set(v); });
    if (this.$hop) this.$main = true;
    this.$whole = this.$w.mark();
    return slot;
  }
  /** Runs the recorded calls; every slot is set when this resolves (none is when it rejects). */
  async run(): Promise<void> {
    if (!this.$open) throw new $PlatformError("INTERNAL", this.$name + ": the batch already ran");
    this.$open = false;
    this.$w.rewind(this.$whole);
    $b.writeU8(this.$w, 0);
    const reply = await this.$binding.transport().execBatch(this.$w.finish(), this.$w.attachments, this.$main);
    const commits = $unwrap(reply, ($r) => this.$reads.map((read) => read($r)));
    for (const commit of commits) commit();
  }
}
