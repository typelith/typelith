// A heap graph is a single UTF-8 document. TCP and CBOR chunk boundaries
// do not imply code point boundaries.
export class SnapshotStream {
  private decoder = new TextDecoder("utf-8", { fatal: true });
  private offset = 0;
  private done = 0;
  private total = 0;
  finished = false;

  accept(frame: Record<string, unknown>, emit: (method: string, params: object) => void): void {
    if (this.finished || frame["kind"] !== "heapSnapshot") throw new Error("invalid stream");
    switch (frame["event"]) {
      case "chunk": {
        const data = frame["data"];
        if (frame["offset"] !== this.offset || !(data instanceof Uint8Array) || !data.length || data.length > 262144) break;
        this.offset += data.length;
        const chunk = this.decoder.decode(data, { stream: true });
        if (chunk) emit("HeapProfiler.addHeapSnapshotChunk", { chunk });
        return;
      }
      case "progress": {
        const done = frame["done"], total = frame["total"];
        if (typeof done !== "number" || typeof total !== "number" || !Number.isSafeInteger(done) ||
            !Number.isSafeInteger(total) || done < this.done || done > total) break;
        this.done = done;
        this.total = total;
        emit("HeapProfiler.reportHeapSnapshotProgress", { done, total });
        return;
      }
      case "finished": {
        if (frame["bytes"] !== this.offset) break;
        const tail = this.decoder.decode();
        if (tail) emit("HeapProfiler.addHeapSnapshotChunk", { chunk: tail });
        this.finished = true;
        emit("HeapProfiler.reportHeapSnapshotProgress", { done: this.total, total: this.total, finished: true });
        return;
      }
    }
    throw new Error("invalid snapshot sequence");
  }
}
