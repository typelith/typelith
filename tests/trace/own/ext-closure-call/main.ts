// A function stored in an object's ext table (an optional property the literal never wrote) is callable as `q.a(...)` / `q.a?.(...)` (BUGS4-3).
type Handler = (e: string) => void;
interface P { x?: number; a?: Handler | undefined }
const q: P = { x: 2 };
q.a = (e) => console.log("direct", e);
console.log("written");
const h = q.a;
console.log("read", h !== undefined);
if (h) h("hi0");
q.a?.("hi1");
