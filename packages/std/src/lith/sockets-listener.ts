import { internal } from "lith:internal:core";
import type { SocketServer } from "lith:internal:system";

export abstract class __SocketBase {
  @internal __defaultHost: string;
  @internal __tls: boolean;
  @internal __takeNativeIfUntouched: () => Promise<{ readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> } | null>;

  constructor(
    defaultHost: string,
    tls: boolean,
    takeNativeIfUntouched: () => Promise<{ readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> } | null>,
  ) {
    this.__defaultHost = defaultHost;
    this.__tls = tls;
    this.__takeNativeIfUntouched = takeNativeIfUntouched;
  }
}

export abstract class __SocketListenerBase {
  @internal __tls: boolean;
  @internal __takeServer: () => SocketServer | null;
  constructor(tls: boolean, takeServer: () => SocketServer | null) {
    this.__tls = tls;
    this.__takeServer = takeServer;
  }
}
