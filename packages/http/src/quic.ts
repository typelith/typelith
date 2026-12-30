// HTTP/3 over QUIC: the part of this package that opens internet sockets. An Android application that reaches this module holds
// the INTERNET permission (lith-native.json), so nothing that works without a network belongs here.
import { quicAcceptor, quicCarrier, type Acceptor, type Carrier } from "lith:native:http23";
import { NativeListener, NativeTransport, U32 } from "./carriers.js";
import type { NativeHandle, QuicListener, QuicListenOptions, QuicTarget, HttpTransport } from "./types.js";
import { whole } from "./wire.js";

const NONE = new Uint8Array(0);
const socketOf = (handle: NativeHandle | undefined): number => handle === undefined ? 0 : whole("handoff", handle.handoff, 0, 1, U32);

/** HTTP/3 over QUIC, without early data. The server is recognised by its key's fingerprint, not by a name. */
export function quic(target: QuicTarget): HttpTransport {
  const carrier = (): Carrier => quicCarrier(target.host, target.port, target.fingerprint ?? undefined, target.identity?.certificate ?? NONE, target.identity?.privateKey ?? NONE, socketOf(target.socket));
  return { connect: async options => new NativeTransport(carrier(), true).connect(options) };
}

class InvalidFingerprint extends Error {
  readonly code = "EINVAL";
  constructor() {
    super("Each client fingerprint must occupy one nonempty line");
  }
}

function lines(clients: readonly string[] | "any"): string | undefined {
  if (clients === "any") return undefined;
  for (const client of clients) {
    if (client === "" || client.includes("\r") || client.includes("\n")) throw new InvalidFingerprint();
  }
  return clients.join("\n");
}

class NativeQuicListener extends NativeListener implements QuicListener {
  readonly #acceptor: Acceptor;
  constructor(acceptor: Acceptor) {
    super(acceptor, true);
    this.#acceptor = acceptor;
  }
  admit(clients: readonly string[] | "any"): void { this.#acceptor.admit(lines(clients)); }
  disconnect(client: string): void { this.#acceptor.disconnect(client); }
}

export async function listenQuic(options: QuicListenOptions): Promise<QuicListener> {
  const { certificate, privateKey } = options.identity;
  return new NativeQuicListener(await quicAcceptor(options.host ?? "127.0.0.1", options.port ?? 0, certificate, privateKey, lines(options.clients), socketOf(options.socket)));
}
