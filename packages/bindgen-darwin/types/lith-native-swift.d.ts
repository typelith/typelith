// The declaration of lith:native:swift as the driver derives it from the macOS liblith.a manifest (readLiblithManifest → writeAppModules; regenerate with that
// pair when crates/lith-swift changes). Lets a plain tsc of packages that import @typelith/bindgen-darwin resolve the native module.
// Generated from the liblith.a manifest (lith driver, driver/project/app-modules.ts). Do not edit.
declare module "lith:native:swift" {
  export type SwiftCallback = {
    id: number;
    args: ArrayBuffer;
    dropped: boolean;
  }
  function __project$SwiftCallback(v0: number, v1: ArrayBuffer, v2: boolean): SwiftCallback;
  export class Swift {
    private constructor();
    static batch(program: (ArrayBuffer | Uint8Array), main: boolean): Promise<Uint8Array>;
    static call(method: string, request: (ArrayBuffer | Uint8Array)): Uint8Array;
    static callAsync(method: string, request: (ArrayBuffer | Uint8Array), main: boolean): Promise<Uint8Array>;
    static load(module: string): void;
    static release(handle: bigint, main: boolean): void;
    static tag(): number;
  }
  export class SwiftListener {
    private constructor();
    close(): void;
    static open(events: (value: SwiftCallback) => void): SwiftListener;
  }
}
