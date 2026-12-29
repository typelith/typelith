/** Whether `value` is a browser DOM element (not a VirtualElement, not an element of the testing host) of its own window's class `name`. */
function isA(value: unknown, name: 'HTMLElement' | 'HTMLInputElement' | 'HTMLTextAreaElement'): boolean {
  const view = (value as { ownerDocument?: { defaultView?: Record<string, unknown> | null } } | null)?.ownerDocument?.defaultView;
  const type = view?.[name] as (abstract new () => unknown) | undefined;
  return type !== undefined && value instanceof type;
}
export function isDom(value: unknown): value is HTMLElement { return isA(value, 'HTMLElement'); }
export function isDomInput(value: unknown): value is HTMLInputElement | HTMLTextAreaElement {
  return isA(value, 'HTMLInputElement') || isA(value, 'HTMLTextAreaElement');
}
