// The declaration of lith:native:winrt as the driver derives it from the Windows liblith.a manifest (readLiblithManifest → writeAppModules; regenerate with that
// pair when crates/lith-winrt changes). Lets a plain tsc of packages that import @typelith/bindgen-windows (device, keychain, picker, notifications, biometrics, share, …) resolve the native module.
// Generated from the liblith.a manifest (lith driver, driver/project/app-modules.ts). Do not edit.
declare module "lith:native:winrt" {
  export type WinRtCallback = {
    id: number;
    args: ArrayBuffer;
    dropped: boolean;
  }
  function __project$WinRtCallback(v0: number, v1: ArrayBuffer, v2: boolean): WinRtCallback;
  export class WinRt {
    private constructor();
    static batch(program: (ArrayBuffer | Uint8Array), main: boolean): Promise<Uint8Array>;
    static call(method: string, request: (ArrayBuffer | Uint8Array)): Uint8Array;
    static callAsync(method: string, request: (ArrayBuffer | Uint8Array), main: boolean): Promise<Uint8Array>;
    static load(table: string): void;
    static release(handle: bigint, main: boolean): void;
  }
  export class WinRtListener {
    private constructor();
    close(): void;
    static open(events: (value: WinRtCallback) => void): WinRtListener;
  }
}
