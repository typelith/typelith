// Closures the runtime invokes, cloned for the literal props their creation sites capture (a component body,
// a spread-forwarding getter object, a nested component). Getters stay getters: they are read when the closure runs.
interface ViewProps {
  id?: string | undefined;
  label?: string | undefined;
  size?: number | undefined;
  disabled?: boolean | undefined;
  onPress?: (() => string) | undefined;
  tone?: string | undefined;
}
const mounted: (() => string)[] = [];
function later(f: () => string): string {
  mounted.push(f);
  return "";
}
function text(v: string | number | boolean | undefined): string {
  return v === undefined ? "-" : String(v);
}
function Base(q: ViewProps): string {
  return later(() => {
    let s = text(q.id) + "/" + text(q.label) + "/" + text(q.size);
    if ("disabled" in q) s += " disabled=" + text(q.disabled);
    const press = q.onPress;
    if (press !== undefined) s += " press=" + press();
    return s + " tone=" + text(q.tone);
  });
}
// A JSX spread onto a component: one getter per declared key, reading the outer props when read.
function Button(p: ViewProps): string {
  return later(() => "button " + Base({
    get id() { return p.id; },
    get label() { return p.label; },
    get size() { return p.size; },
    get disabled() { return p.disabled; },
    get onPress() { return p.onPress; },
    tone: p.tone ?? "primary",
  }));
}
function Badge(p: ViewProps): string {
  return later(() => "badge " + text(p.label) + ("size" in p ? " size=" + text(p.size) : " no-size"));
}
let clicks = 0;
Button({ id: "ok", label: "OK" });
Button({ label: "Cancel", tone: "quiet" });
Button({ get label() { return "clicks " + clicks; }, onPress: () => "pressed" });
Button({ id: "ok", label: "Again" });
Badge({ label: "new" });
Badge({ label: "big", size: 3 });
Base({ id: "raw", disabled: false });
clicks = 2;
for (let i = 0; i < mounted.length; i++) console.log(mounted[i]!());
