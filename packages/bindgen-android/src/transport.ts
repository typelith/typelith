import { TableBridgeTransport, type NativeDispatcher } from "@typelith/bindgen-runtime/bridge";
export { errorReply, type Reply, type Invoke, type CallbackMode, type NativeCallbackEvent as JniEvent } from "@typelith/bindgen-runtime/bridge";
export interface JniDispatcher extends NativeDispatcher { release(handle: bigint): void }

export class AndroidTransport extends TableBridgeTransport<string> {
  constructor(native: JniDispatcher, tables: readonly string[]) {
    super(native, tables, t => t, "android transport: JNI");
  }
}
