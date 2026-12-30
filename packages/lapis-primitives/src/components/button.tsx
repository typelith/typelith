/**
 * The headless button: a `View` with role button. The role makes it a Tab stop and Enter / Space activate it
 * (`onClick`, the one activation event) on every host; `disabled` is the real disabled state (not focusable, not activated, the disabled:
 * variant), `autofocus` focuses it once mounted. It replaces the built-in `Button` element: apps import it from here instead of '@lapisui/core'.
 */
import { a11y, attachments, View, type Child, type ViewProps } from '@lapisui/core';

export interface ButtonProps extends ViewProps {
  disabled?: boolean | undefined;
  autofocus?: boolean | undefined;
  // The state attributes the parts built on it write (a typed spread forwards only declared keys): the fixed data-* ids.
  'data-state'?: string | undefined; 'data-disabled'?: string | undefined; 'data-orientation'?: string | undefined;
  'data-placeholder'?: string | undefined; 'data-highlighted'?: string | undefined; 'data-value'?: string | undefined;
  'data-side'?: string | undefined; 'data-align'?: string | undefined; 'data-active'?: string | undefined; 'data-selected'?: string | undefined;
}
export function Button(p: ButtonProps): Child {
  return <View {...p} role={p.role ?? 'button'} use={attachments(p.use, a11y({ disabled: p.disabled, autofocus: p.autofocus }))} />;
}
