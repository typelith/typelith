// structuredClone of Blob, File and DOMException.
const blob = new Blob(["abc", new Uint8Array([100])], { type: "text/PLAIN" });
const copy = structuredClone<unknown>(blob);
console.log(copy instanceof Blob, copy !== blob, (copy as Blob).type, (copy as Blob).size, await (copy as Blob).text());
console.log(await structuredClone(blob.slice(1, 3, "a/b")).text(), structuredClone(blob.slice(1, 3, "a/b")).type);
const graph = structuredClone({ a: blob, b: blob, list: [blob] });
console.log(graph.a === graph.b, graph.a === graph.list[0], await graph.a.text());

const error = structuredClone<unknown>(new DOMException("stop", "AbortError"));
console.log(error instanceof DOMException, error instanceof Error);
const { name, message, code } = error as DOMException;
console.log(name, message, code);
console.log(structuredClone(new TypeError("t")).name, structuredClone<unknown>(new TypeError("t")) instanceof DOMException);
