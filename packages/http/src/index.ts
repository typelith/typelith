// @typelith/http: the client and server for HTTP/2 and HTTP/3. The built-in lith:http is an HTTP/1.1 server, fetch an HTTP/1.1 client.
// HTTP/2 runs over byte streams (Unix sockets, a child's stdio, any native handle) and HTTP/3 over datagrams,
// with fetch's Request and Response on both sides (types.ts has the contract).
import type { ConnectOptions, Connection, Handler, Listener, ServeOptions, Server, HttpTransport } from "./types.js";

export type * from "./types.js";
export { byteCarrier, byteListener, generateIdentity, listenLocal, local, stdio, streams, type ByteEndpoint } from "./carriers.js";
export { listenQuic, quic } from "./quic.js";

export function connect(transport: HttpTransport, options: ConnectOptions = {}): Promise<Connection> {
  return transport.connect(options);
}

/** Answers every request the listener receives. The server runs until `close`, or until its only connection ends. */
export function serve(listener: Listener, handler: Handler, options: ServeOptions = {}): Server {
  return listener.serve(handler, options);
}
