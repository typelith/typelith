// Type facade for `lith:native:jni` (crates/lith-jni/src/export.rs) used by standalone `tsc --noEmit`
// on capability packages that import `@typelith/bindgen-android`. `lith build` supplies the real manifest-derived
// declarations from `liblith.a` via `driver/project/app-modules.ts`.
declare module "lith:native:jni" {
  export interface JniCallback {
    readonly id: number;
    readonly args: ArrayBuffer;
    readonly dropped: boolean;
  }

  export class Jni {
    private constructor();
    static load(table: string): void;
    static call(method: string, request: Uint8Array): Uint8Array;
    static callAsync(method: string, request: Uint8Array, main: boolean): Promise<Uint8Array>;
    static batch(program: Uint8Array, main: boolean): Promise<Uint8Array>;
    static release(handle: bigint): void;
  }

  export class JniListener {
    private constructor();
    static open(events: (event: JniCallback) => void): JniListener;
    close(): void;
  }
}
