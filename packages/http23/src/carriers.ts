import { Acceptor, Carrier, Keys, Link } from "lith:native:http23";
import { NativeConnection } from "./client.js";
import { NativeServer } from "./server.js";
import type { ByteStreams, ConnectOptions, Connection, Handler, Identity, Listener, NativeHandle, ServeOptions, Server, HttpTransport } from "./types.js";
import { connectTimeout, flowOf, whole } from "./wire.js";

export const U32 = 4294967295;

export class NativeTransport implements HttpTransport {
  readonly #carrier: Carrier;
  readonly #datagrams: boolean;
  constructor(carrier: Carrier, datagrams: boolean) {
    this.#carrier = carrier;
    this.#datagrams = datagrams;
  }
  async connect(options: ConnectOptions): Promise<Connection> {
    const flow = flowOf(options, this.#datagrams, true);
    return new NativeConnection(await Link.connect(this.#carrier, flow.streamWindow, flow.connectionWindow, flow.keepAliveMs, flow.idleTimeoutMs, connectTimeout(options)));
  }
}

export class NativeListener implements Listener {
  readonly address: string;
  readonly port: number;
  readonly #acceptor: Acceptor;
  readonly #datagrams: boolean;
  constructor(acceptor: Acceptor, datagrams: boolean) {
    this.#acceptor = acceptor;
    this.#datagrams = datagrams;
    this.address = acceptor.address();
    this.port = acceptor.port();
  }
  serve(handler: Handler, options: ServeOptions): Server {
    const flow = flowOf(options, this.#datagrams, false);
    return new NativeServer(this.#acceptor.serve(flow.streamWindow, flow.connectionWindow, flow.keepAliveMs, flow.idleTimeoutMs,
      whole("maxConnections", options.maxConnections, 256, 1, 65536), whole("maxStreams", options.maxStreams, 128, 1, 65536),
      whole("maxRequestBody", options.maxRequestBody, 0, 1, Number.MAX_SAFE_INTEGER)), handler);
  }
}

/** A local socket: a Unix socket, or a named pipe on Windows. */
export function local(path: string): HttpTransport {
  return { connect: options => new NativeTransport(Carrier.local(path), false).connect(options) };
}

/**
 * Listens on a local socket. A Unix socket admits only this user, a leftover socket file whose server is gone is replaced,
 * and close removes it. A Windows named pipe admits this user and administrators.
 */
export async function listenLocal(path: string): Promise<Listener> {
  return new NativeListener(await Acceptor.local(path), false);
}

/** One end of a byte stream that can be connected to or served, once. */
export class ByteEndpoint implements HttpTransport, Listener {
  readonly address = "";
  readonly port = 0;
  readonly #carrier: Carrier;
  #stop: ((error?: unknown) => void) | undefined;
  constructor(carrier: Carrier, stop?: (error?: unknown) => void) {
    this.#carrier = carrier;
    this.#stop = stop;
  }
  connect(options: ConnectOptions): Promise<Connection> {
    const stop = this.#stop;
    this.#stop = undefined;
    const pending = new NativeTransport(this.#carrier, false).connect(options);
    if (!stop) return pending;
    return pending.then(connection => {
      void connection.closed.then(() => stop());
      return connection;
    }, error => { stop(error); throw error; });
  }
  serve(handler: Handler, options: ServeOptions): Server {
    const stop = this.#stop;
    this.#stop = undefined;
    try {
      return new NativeListener(Acceptor.single(this.#carrier), false).serve(handler, options);
    } catch (error) {
      stop?.(error);
      throw error;
    }
  }
}

/** A byte stream another package's Rust code offered (`handoff::stream`). */
export function byteCarrier(handle: NativeHandle): ByteEndpoint {
  return new ByteEndpoint(Carrier.handoff(whole("handoff", handle.handoff, 0, 1, U32)));
}

/** A listener another package's Rust code offered (`handoff::listener`). */
export function byteListener(handle: NativeHandle): Listener {
  return new NativeListener(Acceptor.handoff(whole("handoff", handle.handoff, 0, 1, U32)), false);
}

/**
 * This process's standard input and output, for a server started by a parent process. Call it before anything is
 * printed: from then on `console.log` and every other write to standard output go to standard error.
 */
export async function stdio(): Promise<ByteEndpoint> {
  return new ByteEndpoint(await Carrier.stdio());
}

/** A pair of TS byte streams, such as those of a child process. `label` is what the other side's `Peer` shows. */
export function streams(pair: ByteStreams, label: string = ""): ByteEndpoint {
  const carrier = Carrier.streams(label);
  const input = new AbortController();
  const output = new AbortController();
  // On orderly close the last frames must still reach the peer.
  const stop = (error?: unknown): void => {
    input.abort(error);
    if (error !== undefined) output.abort(error);
  };
  void carrier.outgoing()!.pipeTo(pair.writable, { signal: output.signal }).then(() => stop(), stop);
  void pair.readable.pipeTo(carrier.incoming()!, { signal: input.signal }).catch(error => {
    if (!input.signal.aborted) output.abort(error);
  });
  return new ByteEndpoint(carrier, stop);
}

/** A new self-signed key pair (P-256). */
export function generateIdentity(): Identity {
  const keys = new Keys();
  return { certificate: keys.certificate(), privateKey: keys.privateKey(), fingerprint: keys.fingerprint() };
}
