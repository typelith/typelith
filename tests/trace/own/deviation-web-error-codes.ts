// @deviation: #77 — errors of the web interfaces have no code of Node; those of the system keep theirs
import { readFileSync } from "lith:fs";

function show(what: string, fn: () => unknown): void {
  try { fn(); console.log(what, "no error"); } catch (e) {
    console.log(what, (e as Error).name, (e as { code?: unknown }).code, Object.keys(e as object).join());
  }
}
show("url", () => new URL("a", "b"));
show("decoder", () => new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array([255])));
show("stream", () => { const s = new ReadableStream(); s.getReader(); s.getReader(); });
show("DOMException", () => atob("*"));
try { readFileSync("/no/such/file"); } catch (e) { console.log("file", (e as { code?: unknown }).code); }
