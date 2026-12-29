// @deviation: #46 — Dev guards writes to object members.
import { reflect } from "lith:reflect";
class Cell {
  @reflect text: string | undefined = "old";
  method(): string { return "old"; }
}
function replaceMethod(obj: { method: () => string }): void {
  obj.method = () => "new";
}
function write(obj: Record<string, unknown>, key: string, value: unknown): void {
  obj[key] = value;
}
const c = new Cell();
try { replaceMethod(c); } catch (e) { console.log(e instanceof TypeError); }
console.log(c.method(), Object.keys(c).join(","));
const fields = c as unknown as Record<string, unknown>;
try { write(fields, "text", 4); } catch (e) { console.log(e instanceof TypeError); }
console.log(fields["text"]);
write(fields, "text", "ok");
console.log(c.text);
