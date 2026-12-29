// The contract of @typelith/http23. One handler and one client interface for every carrier: a handler cannot tell h2 from
// h3 except through `Peer`. The linker includes HTTP/3 only when the program reaches a QUIC dial or listen call.
// Byte streams (including local sockets, pipes and stdio) and generateIdentity() need no QUIC endpoint.
// HTTP/2 uses the byte stream as supplied. For TLS over TCP, the stream provider handles TLS.

/**
 * Who is at the other end, as the operating system or the socket reports it (never what the peer claims).
 * On Unix, `accepted` is when the server accepted the connection, in nanoseconds on the `lith:process` `hrtime()` clock.
 * Every request on that connection has the same value. On the client it records when the local connect completed.
 */
export type Peer =
  | { readonly kind: "unix"; readonly uid: number; readonly pid: number | null; readonly accepted: bigint }
  | { readonly kind: "pipe"; readonly sid: string }
  | { readonly kind: "udp"; readonly address: string; readonly port: number;
      /** The fingerprint of the public key the peer proved to have; null for a client that showed none. */
      readonly fingerprint: string | null }
  | { readonly kind: "stdio" }
  /** A byte stream handed over by another package or built from TS streams; `label` is what its maker called it. */
  | { readonly kind: "stream"; readonly label: string };

/**
 * Answers one request. Request and response bodies are independent streams: the response may start before the request
 * body has ended, and either side may finish first. `request.signal` aborts when the peer cancels the exchange or the
 * connection is lost. A handler that throws or rejects answers 500. Requests that are on their way together reach handlers
 * in any order, those of one connection too: wait for the answer to a request that has to come first.
 */
export type Handler = (request: Request, peer: Peer) => Response | Promise<Response>;

/**
 * The `code` of the Errors this package throws or rejects with, the same on every carrier. OS codes such as
 * EADDRINUSE also occur.
 */
export type FaultCode =
  /** The peer cancelled or reset this exchange. */
  | "E_RESET"
  /** The peer did not process the request (it is closing, or refused the stream): sending it again is safe. */
  | "E_REFUSED"
  /** The connection was closed in an orderly way, by either side, before the exchange finished. */
  | "E_CLOSED"
  /** The connection broke. */
  | "E_CONNECTION"
  /** No sign of life from the peer for the idle timeout, or no handshake in time. */
  | "ETIMEDOUT"
  /** The server's key is not the pinned one. */
  | "E_FINGERPRINT"
  /** The server does not admit this client's key. */
  | "E_ADMISSION"
  | "E_PROTOCOL"
  /** The name of the peer could not be resolved. */
  | "E_DNS"
  /** An argument, such as an address or a key, is not valid. */
  | "EINVAL"
  /** Headers or a body beyond the limit. */
  | "E_TOO_LARGE"
  /** This side cancelled without giving a reason. */
  | "ECANCELED";

export interface FlowLimits {
  /** Unread bytes the peer may have outstanding on one stream (default 512 KiB). */
  streamWindow?: number;
  /**
   * Unread bytes the peer may have outstanding on the connection, over all its streams (default 8 MiB for a server, 64 MiB
   * for a client). When streams nobody reads have used it up, the others stop too; on QUIC even the heads of new responses.
   */
  connectionWindow?: number;
}

export interface Liveness {
  /** Probe an idle connection this often, in ms. Default: 10000 on QUIC; off (0) on byte streams, where the OS reports the end. */
  keepAliveMs?: number;
  /** Give the connection up after this long without a sign of life, in ms (default 30000; on byte streams only with keepAliveMs). */
  idleTimeoutMs?: number;
}

export interface ServeOptions extends FlowLimits, Liveness {
  /** Connections at a time (default 256); more are refused. */
  maxConnections?: number;
  /**
   * Requests in progress at a time per connection (default 128); the client holds back more until one ends. A response that
   * stays open, such as events, counts. On QUIC this also bounds the memory a connection keeps until it ends: QUIC uses the
   * state of a finished request again, for so many of them. After large request bodies each was measured to hold 28 KiB with
   * the default streamWindow: 3.5 MiB for a connection with 128, 28 MiB with 1024.
   */
  maxStreams?: number;
  /** The largest request body in bytes. Bodies stream, so the default is no limit. */
  maxRequestBody?: number;
}

export interface CloseOptions {
  /** Abort the exchanges in progress instead of letting them finish. */
  force?: boolean;
}

export interface Server {
  /**
   * Settles once the server has stopped, every exchange has ended and its address is free for the next one.
   * The server waits for each response to reach the peer but stops waiting for the handler if the exchange breaks.
   * Rejects when the listener failed for good. The error says where and why. As with an `error` event of a Node server
   * that nobody listens to, the program ends when nobody takes it. A shortage of file descriptors or memory is no such
   * failure: the server says so once on standard error, and accepts again when it is over.
   */
  readonly finished: Promise<void>;
  /** Accept nothing new, let exchanges in progress finish and reach the peer, then close the connections. Never rejects. */
  close(options?: CloseOptions): Promise<void>;
}

export interface ConnectOptions extends FlowLimits, Liveness {
  /** Default 10000. */
  connectTimeoutMs?: number;
}

/** Why a connection ended. */
export interface CloseReason {
  readonly code: FaultCode;
  readonly message: string;
}

export interface Connection {
  readonly protocol: "h2" | "h3";
  readonly peer: Peer;
  /** The fingerprint of the server's key (QUIC); null on byte streams. */
  readonly fingerprint: string | null;
  /** "closing": no new requests, those in progress continue. */
  readonly state: "open" | "closing" | "closed";
  /** Settles (never rejects) when the connection has ended. Reading it keeps the program running until then. */
  readonly closed: Promise<CloseReason>;
  /**
   * fetch over this connection. A string starting with "/" is a path on the peer. The request body is sent while the
   * response is read. Aborting the signal, or cancelling the response body, cancels the exchange at the peer.
   * No redirects are followed and nothing is retried.
   */
  fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
  /** QUIC only: move to a new local socket after the network changed; exchanges continue. */
  rebind(): Promise<void>;
  close(options?: CloseOptions): Promise<void>;
}

/** What `connect` dials, made by `local`, `quic`, `stdio`, `streams` or `byteCarrier`. */
export interface HttpTransport {
  connect(options: ConnectOptions): Promise<Connection>;
}

/** What `serve` accepts from, made by `listenLocal`, `listenQuic`, `stdio`, `streams` or `byteListener`. */
export interface Listener {
  /** The socket path, pipe name or IP address; "" where there is none. */
  readonly address: string;
  /** The UDP port; 0 elsewhere. */
  readonly port: number;
  serve(handler: Handler, options: ServeOptions): Server;
}

/** A self-signed key pair of a server or a client. Store it: the other side knows it by `fingerprint`, which covers the public key only. */
export interface Identity {
  /** X.509, DER. */
  readonly certificate: Uint8Array;
  /** PKCS#8, DER. Secret. */
  readonly privateKey: Uint8Array;
  /** "sha256:" and 64 hex digits over the certificate's SubjectPublicKeyInfo. */
  readonly fingerprint: string;
}

/**
 * A datagram socket or byte stream offered by another package through `lith_http23::handoff`.
 * It can be used once. Packets and bytes never pass through TS.
 */
export interface NativeHandle {
  readonly handoff: number;
}

export interface QuicTarget {
  /** A host name or IP. */
  host: string;
  port: number;
  /** The pinned fingerprint. null accepts any key: read `connection.fingerprint`, store it, and pin it from then on. */
  fingerprint: string | null;
  /** This client's own key, for servers that admit only some or tell their clients apart. */
  identity?: Identity;
  /** Send and receive through this socket instead of one of the OS. `host` must then be an IP. */
  socket?: NativeHandle;
}

export interface QuicListener extends Listener {
  /**
   * Replaces `clients`, also while serving. Connections of clients that are not in the new list are closed at once, with
   * their exchanges; those of others do not notice.
   */
  admit(clients: readonly string[] | "any"): void;
  /**
   * Closes the connections that the client with this fingerprint has now, with their exchanges. Whether it may come back
   * is up to `admit`: with "any" a key that has lost its rights is still let in, and still has its old connections.
   */
  disconnect(client: string): void;
}

export interface QuicListenOptions {
  identity: Identity;
  /**
   * Whom to let in: the fingerprints of the clients' keys, or "any", also those without a key. With "any" the handler must
   * check `peer.fingerprint` unless the underlying transport already controls access.
   */
  clients: readonly string[] | "any";
  /** A numeric IP (default "127.0.0.1"). */
  host?: string;
  /** Default 0: any free port. */
  port?: number;
  /** Listen on this socket instead of one of the OS; host and port are then its own. */
  socket?: NativeHandle;
}

/** Both directions of one byte stream, for instance a child's `{ readable: child.stdout, writable: child.stdin }`. */
export interface ByteStreams {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
}
