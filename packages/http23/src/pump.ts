// Copies a TS body into the native writer of an exchange, one piece at a time: a write settles when the queue in front of
// the protocol's flow control has room.

type Body = ReadableStreamDefaultReader<Uint8Array>;
type Piece = ReadableStreamReadResult<Uint8Array>;

/** `first`: a piece already read; `next`: a read already under way. `failed` is told when the body itself fails; the writer's failures belong to the exchange. */
export async function pump(body: Body, sink: WritableStream<Uint8Array>, failed: (reason: unknown) => void, next?: Promise<Piece>, first: Uint8Array | null = null): Promise<void> {
  const writer = sink.getWriter();
  // reported by the write that follows, or by the exchange
  writer.closed.catch(() => {});
  if (first !== null) {
    try { await writer.write(first); }
    catch (reason) {
      body.cancel(reason).catch(() => {});
      return;
    }
  }
  for (;;) {
    let piece: Piece;
    try {
      piece = await (next ?? body.read());
      next = undefined;
      if (!piece.done && !(piece.value instanceof Uint8Array)) throw new TypeError("A body stream must give Uint8Array chunks");
    } catch (reason) {
      failed(reason);
      writer.abort(reason).catch(() => {});
      body.cancel(reason).catch(() => {});
      return;
    }
    try {
      if (piece.done) {
        await writer.close();
        return;
      }
      await writer.write(piece.value);
    } catch (reason) {
      body.cancel(reason).catch(() => {});
      return;
    }
  }
}

/** Turns of the microtask queue a body of ready chunks needs at most to give one. */
const TURNS = 12;
const LARGEST_WHOLE = 65536;

/**
 * Reads what a body gives without waiting. Either all of it, to go out with the head in one step, or null and the reads
 * to continue with: the head must not wait for a stream whose first bytes come later.
 */
export async function peek(body: Body): Promise<{ whole: Uint8Array } | { whole: null; first: Uint8Array | null; next: Promise<Piece> }> {
  let first: Uint8Array | null = null;
  for (;;) {
    let settled = false;
    const next = body.read();
    const mark = (): void => { settled = true; };
    next.then(mark, mark);
    for (let i = 0; i < TURNS && !settled; i++) await undefined;
    if (!settled) return { whole: null, first, next };
    let piece: Piece;
    try { piece = await next; }
    catch { return { whole: null, first, next }; }
    if (piece.done) return { whole: first ?? new Uint8Array(0) };
    if (first !== null || !(piece.value instanceof Uint8Array) || piece.value.byteLength > LARGEST_WHOLE) return { whole: null, first, next };
    first = piece.value;
  }
}
