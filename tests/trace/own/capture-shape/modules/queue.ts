// The closures are stored here and invoked from this module.
export interface Item {
  title?: string | undefined;
  count?: number | undefined;
}
const pending: (() => string)[] = [];
export function later(f: () => string): void {
  pending.push(f);
}
export function flush(): string[] {
  const out: string[] = [];
  for (const f of pending) out.push(f());
  return out;
}
