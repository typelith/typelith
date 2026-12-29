// Server half of lith-core/dev_transport. Both hosts supply their crypto
// primitives and the socket lifetime, including the 5s handshake deadline.
import { decodeCbor, encodeCbor, maxDevBody } from "./dev-cbor.ts";

export interface DevCrypto {
  randomBytes(size: number): Uint8Array;
  hmac(key: Uint8Array, data: Uint8Array): Uint8Array;
  timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
}

export function devKey(crypto: DevCrypto): string {
  return crypto.randomBytes(32).toHex();
}

function invalid(): never { throw new Error("Invalid dev transport record"); }

function join(a: Uint8Array, b: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(a.length + b.length);
  bytes.set(a);
  bytes.set(b, a.length);
  return bytes;
}

const domain = new TextEncoder().encode("lith-dev-v1");

class Direction {
  private readonly crypto: DevCrypto;
  private readonly key: Uint8Array;
  private sequence = 0n;

  constructor(crypto: DevCrypto, key: Uint8Array) {
    this.crypto = crypto;
    this.key = key;
  }

  tag(body: Uint8Array): Uint8Array {
    if (this.sequence === 0xffffffffffffffffn) invalid();
    const bytes = new Uint8Array(12 + body.length);
    const view = new DataView(bytes.buffer);
    view.setBigUint64(0, this.sequence);
    this.sequence += 1n;
    view.setUint32(8, body.length);
    bytes.set(body, 12);
    return this.crypto.hmac(this.key, bytes);
  }

  frame(body: Uint8Array): Uint8Array {
    const bytes = new Uint8Array(4 + body.length + 32);
    new DataView(bytes.buffer).setUint32(0, body.length);
    bytes.set(body, 4);
    bytes.set(this.tag(body), 4 + body.length);
    return bytes;
  }
}

export class DevWire {
  private readonly key: Uint8Array;
  private readonly crypto: DevCrypto;
  private readonly write: (bytes: Uint8Array) => void;
  private readonly message: (packet: Record<string, unknown>) => void;
  private readonly closed: () => void;
  private challenge?: Uint8Array;
  private rx?: Direction;
  private tx?: Direction;
  private pending = new Uint8Array(64);
  private used = 0;
  /** The channel is over: a bad record, a failed write or `close`. */
  stopped = false;

  constructor(key: string, crypto: DevCrypto, write: (bytes: Uint8Array) => void,
    message: (packet: Record<string, unknown>) => void, closed: () => void) {
    if (key.length !== 64) invalid();
    this.key = Uint8Array.fromHex(key);
    this.crypto = crypto;
    this.write = write;
    this.message = message;
    this.closed = closed;
  }

  get authenticated(): boolean { return this.rx !== undefined; }

  private verify(expected: Uint8Array, actual: Uint8Array): void {
    if (!this.crypto.timingSafeEqual(expected, actual)) invalid();
  }

  private proof(stage: number, transcript: Uint8Array): Uint8Array {
    return this.crypto.hmac(this.key, join(join(domain, Uint8Array.of(stage)), transcript));
  }

  private accept(bytes: Uint8Array): void {
    if (this.challenge === undefined) {
      const client = bytes.subarray(0, 32);
      this.verify(this.proof(1, client), bytes.subarray(32));
      const server = this.crypto.randomBytes(32);
      this.challenge = join(client, server);
      this.pending = new Uint8Array(32);
      this.write(join(server, this.proof(2, this.challenge)));
    } else if (this.rx === undefined) {
      this.verify(this.proof(3, this.challenge), bytes);
      // HKDF-SHA256(PSK, salt=C||S, info=domain, length=64).
      const prk = this.crypto.hmac(this.challenge, this.key);
      const c2s = this.crypto.hmac(prk, join(domain, Uint8Array.of(1)));
      const s2c = this.crypto.hmac(prk, join(join(c2s, domain), Uint8Array.of(2)));
      this.rx = new Direction(this.crypto, c2s);
      this.tx = new Direction(this.crypto, s2c);
      this.pending = new Uint8Array(4);
    } else if (bytes.length === 4) {
      const size = new DataView(bytes.buffer).getUint32(0);
      if (size > maxDevBody) invalid();
      this.pending = new Uint8Array(size + 32);
    } else {
      const size = bytes.length - 32;
      const body = bytes.subarray(0, size);
      this.verify(this.rx.tag(body), bytes.subarray(size));
      if (size === 0) {
        this.stopped = true;
        this.closed();
        return;
      }
      this.pending = new Uint8Array(4);
      const value = decodeCbor(body);
      if (value === null || typeof value !== "object" || Array.isArray(value) || value instanceof Uint8Array) invalid();
      this.message(value as Record<string, unknown>);
    }
  }

  // TCP may split even a length prefix, or coalesce the final proof and
  // several records. Copy each byte once into its bounded destination.
  receive(chunk: Uint8Array): void {
    try {
      let offset = 0;
      while (offset < chunk.length) {
        if (this.stopped) invalid();
        const count = Math.min(this.pending.length - this.used, chunk.length - offset);
        this.pending.set(chunk.subarray(offset, offset + count), this.used);
        offset += count;
        this.used += count;
        if (this.used === this.pending.length) {
          this.used = 0;
          this.accept(this.pending);
        }
      }
    } catch (error) {
      this.stopped = true;
      throw error;
    }
  }

  send(packet: object): void {
    if (!this.tx || this.stopped) invalid();
    // A packet that cannot be encoded is its sender's error: nothing was written, and the channel goes on
    const body = encodeCbor(packet);
    try {
      this.write(this.tx.frame(body));
    } catch (error) {
      this.stopped = true;
      throw error;
    }
  }

  close(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.tx) {
      this.write(this.tx.frame(encodeCbor({ version: 1, type: "dev.close" })));
      this.write(this.tx.frame(new Uint8Array(0)));
    }
  }
}
