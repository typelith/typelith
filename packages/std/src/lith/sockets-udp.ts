// W3C Direct Sockets (`UDPSocket`) over the native datagram handle.
import { Net, type UdpSocketHandle } from "lith:internal:system";
import { __encodeDnsServers } from "./dns-util.js";
import { checkPort } from "./sockets-address.js";
import type { SocketDnsOptions } from "./sockets.js";
import { toBytes } from "./sockets-streams.js";

export interface UDPMessage {
  readonly data: BufferSource;
  readonly remoteAddress?: string;
  readonly remotePort?: number;
}

export interface UDPReceivedMessage {
  readonly data: Uint8Array;
  readonly remoteAddress: string;
  readonly remotePort: number;
}

export interface UDPSocketOptions {
  readonly remoteAddress?: string;
  readonly remotePort?: number;
  readonly localAddress?: string;
  readonly localPort?: number;
  readonly dns?: SocketDnsOptions;
}

export interface UDPSocketOpenInfo {
  readonly readable: ReadableStream<UDPReceivedMessage>;
  readonly writable: WritableStream<UDPMessage>;
  readonly remoteAddress?: string;
  readonly remotePort?: number;
  readonly localAddress?: string;
  readonly localPort?: number;
}

export class UDPSocket implements AsyncDisposable {
  readonly opened: Promise<UDPSocketOpenInfo>;
  readonly closed: Promise<void>;
  #handlePromise: Promise<UdpSocketHandle>;
  #closedFlag = false;
  readonly #closing = Promise.withResolvers<void>();
  #closedSettled = false;

  constructor(options?: UDPSocketOptions) {
    const hasRemote = options?.remoteAddress !== undefined || options?.remotePort !== undefined;
    if (hasRemote && (options?.remoteAddress === undefined || options?.remotePort === undefined)) {
      throw new TypeError("UDPSocket requires both remoteAddress and remotePort when connecting to a remote peer");
    }
    const hasLocal = options?.localAddress !== undefined || options?.localPort !== undefined;
    const localHost = options?.localAddress ?? "0.0.0.0";
    const localPort = options?.localPort === undefined ? 0 : checkPort(options.localPort, true);
    const remoteHost = options?.remoteAddress ?? "";
    const remotePort = options?.remotePort === undefined ? 0 : checkPort(options.remotePort, false);
    const dns = __encodeDnsServers(options?.dns?.servers);

    this.closed = this.#closing.promise;
    this.closed.catch(() => undefined);

    const finishOk = (): void => {
      if (!this.#closedSettled) {
        this.#closedSettled = true;
        this.#closing.resolve();
      }
    };
    const finishErr = (e: unknown): void => {
      if (!this.#closedSettled) {
        this.#closedSettled = true;
        this.#closing.reject(e);
      }
    };

    this.#handlePromise = Net.openUdpSocket(
      hasLocal,
      localHost,
      localPort,
      hasRemote,
      remoteHost,
      remotePort,
      dns.transports,
      dns.hosts,
      dns.ports,
      dns.serverNames,
      dns.cas,
    );

    this.opened = this.#handlePromise.then(
      (handle) => {
        if (this.#closedFlag) {
          handle.close();
          finishOk();
        }
        const readable = new ReadableStream<UDPReceivedMessage>({
          pull: async (controller) => {
            if (this.#closedFlag) {
              controller.close();
              return;
            }
            try {
              const packet = await handle.receive();
              controller.enqueue({
                data: new Uint8Array(packet.data),
                remoteAddress: packet.address,
                remotePort: packet.port,
              });
            } catch (e) {
              if (this.#closedFlag) {
                controller.close();
                return;
              }
              controller.error(e);
            }
          },
          cancel: () => {
            void this.close();
          },
        });

        const writable = new WritableStream<UDPMessage>({
          write: async (msg) => {
            if (this.#closedFlag) throw new TypeError("UDPSocket is closed");
            const bytes = toBytes(msg.data);
            if (hasRemote) {
              if (msg.remoteAddress !== undefined || msg.remotePort !== undefined) {
                throw new TypeError("Connected UDPSocket cannot override remoteAddress or remotePort per message");
              }
              await handle.send(bytes, "", 0);
            } else {
              if (msg.remoteAddress === undefined || msg.remotePort === undefined) {
                throw new TypeError("Unconnected UDPSocket requires remoteAddress and remotePort on each message");
              }
              await handle.send(bytes, msg.remoteAddress, checkPort(msg.remotePort, false));
            }
          },
          close: () => {
            void this.close();
          },
          abort: () => {
            void this.close();
          },
        });

        const remoteAddr = handle.remoteAddress();
        const remotePrt = handle.remotePort();
        return {
          readable,
          writable,
          localAddress: handle.localAddress(),
          localPort: handle.local_port,
          ...(remoteAddr !== undefined ? { remoteAddress: remoteAddr } : {}),
          ...(remotePrt !== undefined ? { remotePort: remotePrt } : {}),
        };
      },
      (err) => {
        finishErr(err);
        throw err;
      },
    );
    this.opened.catch(() => undefined);
  }

  async close(): Promise<void> {
    if (!this.#closedFlag) {
      this.#closedFlag = true;
      try {
        const handle = await this.#handlePromise;
        handle.close();
        if (!this.#closedSettled) {
          this.#closedSettled = true;
          this.#closing.resolve();
        }
      } catch {
        // already rejected by #handlePromise
      }
    }
    return this.closed;
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }
}
