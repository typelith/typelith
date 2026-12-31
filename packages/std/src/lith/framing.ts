/**
 * Splits text that comes in chunks at LF and, for `sse`, at CR and CRLF. A bare CR ends its line at once, even if the
 * transport stalls there, and swallows just one following LF. `pending` is the line that has no end yet.
 */
export function splitLines(sse: boolean, emit: (line: string) => void): { feed(chunk: string): void; pending(): string } {
  let pending = "";
  let cr = false;
  return {
    feed(chunk) {
      let start = 0;
      for (let i = 0; i < chunk.length; i++) {
        const ch = chunk.charCodeAt(i);
        if (cr) {
          cr = false;
          if (ch === 10) { start = i + 1; continue; }
        }
        if (ch !== 10 && !(sse && ch === 13)) continue;
        emit(pending + chunk.slice(start, i));
        pending = "";
        start = i + 1;
        cr = ch === 13;
      }
      pending += chunk.slice(start);
    },
    pending: () => pending,
  };
}

export function lines<T>(sse: boolean, emit: (line: string, c: TransformStreamDefaultController<T>) => void): Transformer<string, T> {
  let to: TransformStreamDefaultController<T> | undefined;
  const split = splitLines(sse, (line) => emit(!sse && line.endsWith("\r") ? line.slice(0, -1) : line, to!));
  return {
    start(c) { to = c; },
    transform(chunk) { split.feed(chunk); },
    flush(c) { if (!sse && split.pending()) emit(split.pending(), c); },
  };
}

export function events<T>(make: (event: string, data: string, id: string, retry: number | undefined) => T): Transformer<string, T> {
  let data = "";
  let event = "";
  let id = "";
  let retry: number | undefined;
  let first = true;
  return lines<T>(true, (raw, c) => {
    const line = first && raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    first = false;
    if (!line) {
      // HTML 9.2 "dispatch the event": an empty data buffer drops the data and event-name buffers, nothing else. A retry
      // set by a data-less frame is the reconnection time in force, so it rides on the next event actually dispatched.
      if (data) {
        c.enqueue(make(event || "message", data.slice(0, -1), id, retry));
        retry = undefined;
      }
      data = "";
      event = "";
      return;
    }
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") data += value + "\n";
    else if (field === "event") event = value;
    else if (field === "id" && !value.includes("\0")) id = value;
    else if (field === "retry" && /^[0-9]+$/.test(value)) retry = Number(value);
  });
}
