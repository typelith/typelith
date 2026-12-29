// Sockets use the same byte streams as fetch. Explicit reads preserve the caller's
// buffer (a WHATWG BYOB read transfers it) and keep any unread suffix.
import { Net, type TcpListener as NativeTcpListener, type UnixListener as NativeUnixListener, type UdpSocket as NativeUdpSocket } from "lith:internal:system";

export interface Address {
  host: string;
  port: number;
}

function port(value: number): number {
  if (!(value >= 0 && value <= 65535 && Number.isInteger(value))) throw new RangeError("Invalid port");
  return value;
}

export async function resolveDns(host: string, type?: "A" | "AAAA"): Promise<string[]> {
  const all = await Net.lookup(host);
  if (type === undefined) return all;
  if (type !== "A" && type !== "AAAA") throw new TypeError("Expected A or AAAA");
  const addresses: string[] = [];
  for (const ip of all) {
    if ((ip.indexOf(":") >= 0) === (type === "AAAA")) addresses.push(ip);
  }
  return addresses;
}

export async function lookup(host: string): Promise<{ address: string; family: number }> {
  const address = (await Net.lookup(host))[0]!;
  return { address, family: address.indexOf(":") < 0 ? 4 : 6 };
}

export class SocketStream {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  #reader: ReadableStreamBYOBReader | null = null;
  #writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  #storage: Uint8Array | null = null;
  #pending: Uint8Array | null = null;
  #offset: number = 0;
  #reading: boolean = false;
  #closed: boolean = false;

  constructor(readable: ReadableStream<Uint8Array>, writable: WritableStream<Uint8Array>) {
    this.readable = readable;
    this.writable = writable;
  }
  async read(buffer: Uint8Array): Promise<number | null> {
    if (this.#reading) throw new TypeError("Read in progress");
    if (this.#closed) throw new Error("Socket closed");
    if (buffer.length === 0) return 0;
    this.#reading = true;
    try {
      if (this.#reader === null) this.#reader = this.readable.getReader({ mode: "byob" });
      if (this.#pending === null) {
        // Cycle one backing store through the native BYOB producer. A direct
        // transfer of buffer would detach the caller's view and its aliases.
        const storage = this.#storage ?? new Uint8Array(16384);
        this.#storage = null;
        const item = await this.#reader.read(storage);
        if (item.done) return null;
        this.#storage = new Uint8Array(item.value.buffer);
        this.#pending = item.value;
        this.#offset = 0;
      }
      const data = this.#pending;
      const count = Math.min(buffer.length, data.length - this.#offset);
      for (let i = 0; i < count; i++) buffer[i] = data[this.#offset + i]!;
      this.#offset += count;
      if (this.#offset === data.length) this.#pending = null;
      return count;
    } finally {
      this.#reading = false;
    }
  }
  async write(buffer: Uint8Array): Promise<number> {
    if (this.#closed) throw new Error("Socket closed");
    if (this.#writer === null) this.#writer = this.writable.getWriter();
    const size = buffer.length;
    await this.#writer.write(buffer);
    return size;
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
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

export class TcpStream extends SocketStream {}
export class UnixStream extends SocketStream {}

export async function connectTcp(options: Address): Promise<TcpStream> {
  const socket = await Net.connectTcp(options.host, port(options.port));
  return new TcpStream(socket.readable()!, socket.writable()!);
}
export async function connectTls(options: Address): Promise<TcpStream> {
  const socket = await Net.connectTls(options.host, port(options.port));
  return new TcpStream(socket.readable()!, socket.writable()!);
}
export async function connectUnix(path: string): Promise<UnixStream> {
  const socket = await Net.connectUnix(path);
  return new UnixStream(socket.readable()!, socket.writable()!);
}

export interface TcpListener {
  readonly port: number;
  accept(): Promise<TcpStream>;
  close(): void;
  [Symbol.dispose](): void;
}
class TcpServer implements TcpListener {
  #handle: NativeTcpListener;
  constructor(handle: NativeTcpListener) { this.#handle = handle; }
  get port(): number { return this.#handle.port; }
  async accept(): Promise<TcpStream> {
    const socket = await this.#handle.accept();
    return new TcpStream(socket.readable()!, socket.writable()!);
  }
  close(): void { this.#handle.close(); }
  [Symbol.dispose](): void { this.close(); }
}
export async function listenTcp(options: Address): Promise<TcpListener> {
  return new TcpServer(await Net.listenTcp(options.host, port(options.port)));
}

export interface UnixListener {
  accept(): Promise<UnixStream>;
  close(): void;
  [Symbol.dispose](): void;
}
class UnixServer implements UnixListener {
  #handle: NativeUnixListener;
  constructor(handle: NativeUnixListener) { this.#handle = handle; }
  async accept(): Promise<UnixStream> {
    const socket = await this.#handle.accept();
    return new UnixStream(socket.readable()!, socket.writable()!);
  }
  close(): void { this.#handle.close(); }
  [Symbol.dispose](): void { this.close(); }
}
export async function listenUnix(path: string): Promise<UnixListener> {
  return new UnixServer(await Net.listenUnix(path));
}

export interface Datagram extends Address { data: Uint8Array }
export interface UdpSocket {
  readonly port: number;
  send(data: Uint8Array, to: Address): Promise<number>;
  receive(): Promise<Datagram>;
  close(): void;
  [Symbol.dispose](): void;
}
class Udp implements UdpSocket {
  #handle: NativeUdpSocket;
  constructor(handle: NativeUdpSocket) { this.#handle = handle; }
  get port(): number { return this.#handle.port; }
  send(data: Uint8Array, to: Address): Promise<number> {
    return this.#handle.send(data, to.host, port(to.port));
  }
  async receive(): Promise<Datagram> {
    const packet = await this.#handle.receive();
    return { host: packet.address, port: packet.port, data: new Uint8Array(packet.data) };
  }
  close(): void { this.#handle.close(); }
  [Symbol.dispose](): void { this.close(); }
}
export async function bindUdp(options: Address): Promise<UdpSocket> {
  return new Udp(await Net.bindUdp(options.host, port(options.port)));
}
