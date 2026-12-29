import type { HotChannel, PrepareReconnect } from "../hot-reload/hot-channel.ts";

// The underlying stream must never abandon a partial ACK on pause. Start one
// read and account only for time in which every isolate can reach idle.
export class HotBarrier {
  private stopped = new Set<number>();
  private changes = new Set<() => void>();

  set(id: number, paused: boolean): void {
    const wasRunning = this.stopped.size === 0;
    if (paused) this.stopped.add(id);
    else this.stopped.delete(id);
    if (wasRunning !== (this.stopped.size === 0)) for (const notify of this.changes) notify();
  }

  async running(): Promise<void> {
    if (!this.stopped.size) return;
    await new Promise<void>(resolve => {
      const wake = (): void => {
        if (this.stopped.size) return;
        this.changes.delete(wake);
        resolve();
      };
      this.changes.add(wake);
    });
  }

  channel(stream: HotChannel): HotChannel {
    return {
      setReconnect: prepare => stream.setReconnect?.(prepare && (next => prepare(this.channel(next)))),
      write: bytes => stream.write(bytes),
      read: (timeout) => {
        if (timeout === undefined) return stream.read();
        const cancel = new AbortController();
        let remaining = timeout;
        let started = 0;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let update: () => void;
        const expired = new Promise<undefined>(resolve => {
          update = () => {
            if (timer !== undefined) {
              clearTimeout(timer);
              timer = undefined;
              remaining -= performance.now() - started;
            }
            if (!this.stopped.size) {
              started = performance.now();
              timer = setTimeout(() => resolve(undefined), remaining);
            }
          };
          this.changes.add(update);
          update();
        });
        return Promise.race([stream.read(undefined, cancel.signal), expired]).finally(() => {
          this.changes.delete(update);
          if (timer !== undefined) clearTimeout(timer);
          cancel.abort();
        });
      },
    };
  }
}

export interface DevPeer {
  send(packet: object): void;
  close(): void;
}
type Frame = Record<string, unknown>;

// One reader per child generation. A late close from an old connection
// must never cancel the next child's pending hello.
export class HotInbox implements HotChannel {
  peer: DevPeer | undefined;
  private prepare: PrepareReconnect | undefined;
  private candidate: HotInbox | undefined;
  private queue: Frame[] = [];
  private ended = false;
  private waiter: ((packet?: Frame) => void) | undefined;

  setReconnect(prepare: PrepareReconnect | undefined): void {
    this.prepare = prepare;
    this.candidate?.close();
    this.candidate = undefined;
  }

  close(): void {
    this.setReconnect(undefined);
    if (this.ended) return;
    this.end();
    this.peer?.close();
  }

  // A stalled hello cannot block a later attempt. A transport EOF on the
  // previous peer, unlike retirement, still permits recovery of a lost ACK.
  async replace(next: HotInbox, publish: () => void, refused: (error: unknown) => void): Promise<void> {
    this.candidate?.close();
    this.candidate = next;
    try {
      if (!this.prepare) throw new Error("duplicate hot connection");
      const commit = await this.prepare(next);
      if (this.candidate !== next || next.ended) return;
      commit();
      publish();
    } catch (error) {
      next.close();
      refused(error);
      return;
    } finally {
      if (this.candidate === next) this.candidate = undefined;
    }
    this.close();
  }

  push(packet: Frame): void {
    if (this.ended || this.queue.length >= 16) throw new Error("unexpected hot packet");
    if (this.waiter) this.waiter(packet);
    else this.queue.push(packet);
  }

  end(): void {
    this.ended = true;
    this.waiter?.();
  }

  async read(timeout?: number, cancel?: AbortSignal): Promise<Frame | undefined> {
    if (this.queue.length) return this.queue.shift();
    if (this.ended || this.waiter) throw new Error("closed or busy hot channel");
    return new Promise<Frame | undefined>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stop = (): void => this.waiter?.();
      const waiter = (packet?: Frame): void => {
        if (timer !== undefined) clearTimeout(timer);
        cancel?.removeEventListener("abort", stop);
        if (this.waiter === waiter) this.waiter = undefined;
        if (this.ended) reject(new Error("hot executor closed the channel"));
        else resolve(packet);
      };
      this.waiter = waiter;
      if (timeout !== undefined) timer = setTimeout(stop, timeout);
      cancel?.addEventListener("abort", stop, { once: true });
    });
  }

  async write(packet: Frame): Promise<void> {
    if (!this.peer || this.ended) throw new Error("hot executor disconnected");
    this.peer.send(packet);
  }
}
