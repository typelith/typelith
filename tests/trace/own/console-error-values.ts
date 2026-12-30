// Keep only the heading on hosts that capture a stack.
function withoutFrames(e: Error): Error {
  const view = e as { stack?: string };
  if (view.stack !== undefined) view.stack = e.toString();
  return e;
}

class ParseError extends Error {}
const renamed = new ParseError("line one\nline two");
renamed.name = "ParseError";
console.log({ error: withoutFrames(new TypeError("bad input")) });
console.log([withoutFrames(new Error("")), withoutFrames(renamed)]);

class FileError extends Error {
  override name = "FileError";
  code = "ENOENT";
  override stack = this.toString() + "\n    at read (file.ts:1:1)";
}
const missing = new FileError("missing", { cause: "gone" });
console.log(missing);
console.log("open", missing);
console.error("open", missing);
console.log({ error: missing }, [missing]);

const loop = new FileError("loop", { cause: null });
loop.cause = loop;
console.log(loop);

class BatchError extends AggregateError {
  override name = "BatchError";
  override stack = this.toString() + "\n    at batch (file.ts:2:1)";
}
console.log(new BatchError([1, "two"], "failed", { cause: 0 }));
