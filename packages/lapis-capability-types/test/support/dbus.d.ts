// A type facade for `@typelith/bindgen-dbus` in the checker-only contract test (the contracts.test.mjs suites of biometrics and lapis-capability-types): packages/bindgen-dbus/src/index.ts imports
// `lith:native:dbus`, which only exists inside a `lith build`. The shapes below are the ones the generated modules
// (src/gen/linux.gen.ts) and the Linux hosts use; the end-to-end tests build the real thing.
declare module "@typelith/bindgen-dbus" {
  export interface DBusMember {
    readonly kind: "proxy" | "call" | "get" | "set" | "signal";
    readonly interface: string;
    readonly member: string;
    readonly in: string;
    readonly out: string;
    readonly noReply?: true;
  }
  export interface Reply { readonly bytes: Uint8Array; readonly attachments: readonly Uint8Array[] }
  export class DBusTransport {
    constructor(...tables: ReadonlyArray<Readonly<Record<string, DBusMember>>>);
    uniqueName(bus: { readonly kind: "session" } | { readonly kind: "system" } | { readonly kind: "address"; readonly address: string }): string;
    close(): Promise<void>;
    call(method: string, request: Uint8Array, attachments: readonly Uint8Array[]): Reply;
    callAsync(method: string, request: Uint8Array, attachments: readonly Uint8Array[], main: boolean): Promise<Reply>;
    execBatch(program: Uint8Array, attachments: readonly Uint8Array[], main: boolean): Promise<Reply>;
    callback(mode: "async" | "capture-before-return" | "native-sync" | "deferred", invoke: (bytes: Uint8Array, attachments: readonly Uint8Array[]) => Reply | Promise<Reply>): bigint;
    release(handle: bigint, main: boolean): Promise<void>;
    [Symbol.asyncDispose](): Promise<void>;
  }
  export function dbusServiceAbsent(error: unknown): boolean;
  export function platformCode(error: unknown): string | null;
}
