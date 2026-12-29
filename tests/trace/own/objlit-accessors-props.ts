// Merging props with object literal getters (the shape of part() in packages/lapis/src/components/shared.ts): a type-annotated literal mixes getters,
// string-keyed getters and ordinary fields, then writes handler fields through `as unknown as Record<…>`; an interface-typed value is passed to a caller that sees only plain properties.

type Handler = (event: { type: string; defaultPrevented: boolean }) => void;
const handlerNames = ['onClick', 'onKeyDown', 'onFocus'] as const;
type HandlerName = (typeof handlerNames)[number];

interface ElementProps {
  class?: string | undefined;
  style?: string | undefined;
  id?: string | undefined;
  tabIndex?: number | undefined;
  role?: string | undefined;
  'aria-label'?: string | undefined;
  disabled?: boolean | undefined;
  ref?: { current: string } | undefined;
  htmlAttributes?: readonly [string, () => string | number | boolean | undefined][];
  onClick?: Handler | undefined;
  onKeyDown?: Handler | undefined;
  onFocus?: Handler | undefined;
}
interface Own {
  attrs?: readonly [string, () => string | number | boolean | undefined][];
  role?: string;
  id?: () => string | undefined;
  label?: () => string | undefined;
  disabled?: () => boolean | undefined;
  on?: Partial<Record<HandlerName, Handler>>;
}

function compose(user: Handler | undefined, own: Handler | undefined): Handler | undefined {
  if (user === undefined) return own;
  if (own === undefined) return user;
  return event => { user(event); if (!event.defaultPrevented) own(event); };
}

const out: string[] = [];
function part(user: ElementProps, own: Own): ElementProps {
  const props: ElementProps = {
    get class() { return user.class; },
    get id() { return own.id ? own.id() : user.id; },
    get role() { return user.role ?? own.role; },
    get 'aria-label'() { return user['aria-label'] ?? own.label?.(); },
    get disabled() { return own.disabled?.(); },
    ref: user.ref,
    htmlAttributes: [...user.htmlAttributes ?? [], ...own.attrs ?? []],
  };
  const handlers = props as unknown as Record<HandlerName, Handler | undefined>, given = user as unknown as Record<HandlerName, Handler | undefined>;
  for (const name of handlerNames) {
    const handler = compose(given[name], own.on?.[name]);
    if (handler !== undefined) handlers[name] = handler;
  }
  return props;
}

// the render side sees only ElementProps (plain optional properties): every read goes through the getter for the latest value
function render(p: ElementProps): string {
  const attrs = (p.htmlAttributes ?? []).map(([k, v]) => k + "=" + String(v())).join(" ");
  return [p.class, p.id, p.role, p['aria-label'], p.disabled, p.ref?.current, attrs].map((x) => String(x)).join("|");
}

let cls = "btn";
let open = false;
let label: string | undefined = undefined;
const user: ElementProps = {
  get class() { return cls; },
  ref: { current: "r1" },
  htmlAttributes: [["data-user", () => "u"]],
  onClick: (e) => { out.push("user " + e.type); },
};
const merged = part(user, {
  role: "switch",
  id: () => "sw-1",
  label: () => label,
  disabled: () => !open,
  attrs: [["data-state", () => (open ? "on" : "off")]],
  on: { onClick: (e) => { out.push("own " + e.type); open = !open; }, onKeyDown: (e) => { out.push("key " + e.type); } },
});
console.log(render(merged));
cls = "btn active";
label = "Toggle";
merged.onClick?.({ type: "click", defaultPrevented: false });
console.log(render(merged), out.join(","));
merged.onKeyDown?.({ type: "keydown", defaultPrevented: false });
console.log(merged.onFocus === undefined, out.join(","));
console.log(Object.keys(merged).join(","));
console.log(JSON.stringify(merged));
// spread reads each getter once and gives plain fields (the key set is not printed: with more than 4 possibly-absent members the fallback applies and absent members become keys too)
const plain = { ...merged };
cls = "changed";
console.log(plain.class, merged.class, plain.id, plain.role, plain['aria-label'], plain.disabled, plain.htmlAttributes?.length);

// generic props (the shape of Show / Provider): getter fields flow through type parameters
interface ShowProps<T> { readonly when: T; readonly children: (v: T) => string; fallback?: string }
function Show<T>(p: ShowProps<T>): () => string {
  return () => (p.when ? p.children(p.when) : p.fallback ?? "-");
}
let count = 0;
const view = Show({ get when() { return count; }, children: (n) => "count " + n });
console.log(view());
count = 3;
console.log(view());
interface ProviderProps<V> { value: V; readonly children?: string }
function Provider<V>(p: ProviderProps<V>): string { return String(p.value as unknown) + ":" + (p.children ?? ""); }
let kids = "a";
const prov = { value: 7, get children() { return kids; } };
console.log(Provider(prov));
kids = "b";
console.log(Provider(prov));

// event objects: getters read state in a closure, methods change it
let prevented = false;
const ev = { get defaultPrevented() { return prevented; }, preventDefault() { prevented = true; } };
function onSelect(e: { readonly defaultPrevented: boolean; preventDefault(): void }): boolean { e.preventDefault(); return e.defaultPrevented; }
console.log(ev.defaultPrevented, onSelect(ev), ev.defaultPrevented);
