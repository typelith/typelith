// SSE accepts bare CR as well as CRLF and LF. Dispatch on CR immediately,
// even if the transport stalls there, and swallow just one following LF.
export function lines<T>(sse: boolean, emit: (line: string, c: TransformStreamDefaultController<T>) => void): Transformer<string, T> {
  let pending = "";
  let cr = false;
  return {
    transform(chunk, c) {
      let start = 0;
      for (let i = 0; i < chunk.length; i++) {
        const ch = chunk.charCodeAt(i);
        if (cr) {
          cr = false;
          if (ch === 10) { start = i + 1; continue; }
        }
        if (ch !== 10 && !(sse && ch === 13)) continue;
        const line = pending + chunk.slice(start, i);
        emit(!sse && line.endsWith("\r") ? line.slice(0, -1) : line, c);
        pending = "";
        start = i + 1;
        cr = ch === 13;
      }
      pending += chunk.slice(start);
    },
    flush(c) { if (!sse && pending) emit(pending, c); },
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
