// Bootstrap-only shim for `@typelith/host-native` (`inspector-worker.ts`) while
// Stage 1 compiles against the previous generation's `lib/lith/std` (see
// `docs/toolchain/self-hosting.md#what-has-to-wait-for-the-next-generation`).
// Restricted to `ownerPackage: "@typelith/host-native"` in `module-keys.ts`;
// user code imports `lith:sockets` and `lith:dns`.
import { listen, type SocketListener } from "./sockets.js";

export interface Address {
  host: string;
  port: number;
}

export class SocketStream {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  #reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  #writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  #pending: Uint8Array | null = null;
  #offset = 0;
  #closed = false;

  constructor(readable: ReadableStream<Uint8Array>, writable: WritableStream<Uint8Array>) {
    this.readable = readable;
    this.writable = writable;
  }

  async read(buffer: Uint8Array): Promise<number | null> {
    if (this.#closed) throw new Error("Socket closed");
    if (buffer.length === 0) return 0;
    if (this.#reader === null) this.#reader = this.readable.getReader();
    if (this.#pending === null) {
      const item = await this.#reader.read();
      if (item.done) return null;
      this.#pending = item.value;
      this.#offset = 0;
    }
    const data = this.#pending;
    const count = Math.min(buffer.length, data.length - this.#offset);
    buffer.set(data.subarray(this.#offset, this.#offset + count), 0);
    this.#offset += count;
    if (this.#offset === data.length) this.#pending = null;
    return count;
  }

  async write(buffer: Uint8Array): Promise<number> {
    if (this.#closed) throw new Error("Socket closed");
    if (this.#writer === null) this.#writer = this.writable.getWriter();
    await this.#writer.write(buffer);
    return buffer.length;
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    try {
      if (this.#reader !== null) await this.#reader.cancel();
      else await this.readable.cancel();
    } finally {
      if (this.#writer !== null) await this.#writer.close();
      else await this.writable.close();
    }
  }
}

export interface TcpListener {
  readonly port: number;
  accept(): Promise<SocketStream>;
  close(): void;
}

class BootstrapTcpListener implements TcpListener {
  #listener: SocketListener;
  constructor(listener: SocketListener) {
    this.#listener = listener;
  }
  get port(): number {
    return this.#listener.port;
  }
  async accept(): Promise<SocketStream> {
    const sock = await this.#listener.accept();
    return new SocketStream(sock.readable, sock.writable);
  }
  close(): void {
    void this.#listener.close();
  }
}

export async function listenTcp(options: Address): Promise<TcpListener> {
  return new BootstrapTcpListener(listen({ hostname: options.host, port: options.port }));
}
