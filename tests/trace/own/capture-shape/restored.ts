// Capture-shape soundness negative: a creation site that appears only after its closure was specialized. `Button` is called only
// from inside another closure (`screen`'s), so m3-capture-shapes first treats it as an unreferenced maker; that closure does
// not inline it, so `Button` comes back after `attach`'s closure was decided from its one other site (`Sheet`'s
// { role, modal }). The late site captures { role, label }: its closure must not run the body bound to { role, modal }.
interface Opts {
  role?: string | undefined;
  modal?: boolean | undefined;
  label?: string | undefined;
}
const attached: (() => string)[] = [];
function attach(o: Opts): void {
  attached.push(() => {
    let s = "role=" + ("role" in o ? String(o.role) : "-");
    if ("modal" in o) s += " modal=" + String(o.modal);
    if ("label" in o) s += " label=" + String(o.label);
    return s;
  });
}
function Sheet(): void {
  attach({ role: "dialog", modal: true });
}
// Bigger than the inliner copies at a cold site (INLINE_MAX_SIZE), so the closure calling it keeps the call.
function Button(p: Opts): () => string {
  let tag = "";
  for (let i = 0; i < 3; i++) tag += String.fromCharCode(97 + i + tag.length);
  const words: string[] = [];
  for (const w of (p.label ?? "").split(" ")) if (w.length > 0) words.push(w.toUpperCase());
  let sum = 0;
  for (const w of words) for (let k = 0; k < w.length; k++) sum = (sum * 31 + w.charCodeAt(k)) % 1000;
  let odd = 0;
  for (let k = 0; k < sum; k++) if (k % 7 === 3) odd++;
  const kind = sum > 500 ? "big" : sum > 100 ? "mid" : "small";
  return () => {
    attach({ role: "button", label: p.label });
    return tag + " " + words.join("+") + " " + kind + " " + odd;
  };
}
function screen(cfg: { title: string }): () => string {
  return () => Button({ label: cfg.title + " 0" })() + "; " + Button({ label: cfg.title + " 1" })();
}
Sheet();
const shown = screen({ title: "ok go" });
console.log(shown());
for (const f of attached) console.log(f());
