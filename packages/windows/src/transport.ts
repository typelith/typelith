import { TableBridgeTransport, type NativeDispatcher } from "@typelith/bindgen-runtime/bridge";
export { errorReply, type Reply, type Invoke, type CallbackMode, type NativeCallbackEvent as WinRtEvent } from "@typelith/bindgen-runtime/bridge";
export type WinRtDispatcher = NativeDispatcher;

/** A `<name>.winrt.gen.ts` module (`import * as TABLE from "./gen/<name>.winrt.gen.js"`). */
export interface WinRtTable {
  readonly WINRT_MEMBERS: Readonly<Record<string, unknown>>;
  readonly WINRT_STRUCTS: Readonly<Record<string, unknown>>;
  readonly WINRT_ENUMS: Readonly<Record<string, unknown>>;
}

/** The text the dispatcher reads (lith-core winrt/table.rs). */
export function tableText(table: WinRtTable): string {
  return JSON.stringify({ members: table.WINRT_MEMBERS, structs: table.WINRT_STRUCTS, enums: table.WINRT_ENUMS });
}

export class WinRtTransport extends TableBridgeTransport<WinRtTable> {
  constructor(native: WinRtDispatcher, tables: readonly WinRtTable[]) {
    super(native, tables, tableText, "windows transport: WinRT");
  }
}
