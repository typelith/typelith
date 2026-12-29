// Runtime placeholder of @typelith/i18n/macro: these names exist only at compile time and are rewritten by the macro (see macro.d.ts).
function notExpanded(name) {
  return () => {
    throw new Error(`@typelith/i18n/macro: ${name} was not expanded (add "@typelith/i18n" to the dependencies in package.json, or the Vite plugin)`);
  };
}
export const t = notExpanded('t');
export const msg = notExpanded('msg');
export const plural = notExpanded('plural');
export const selectOrdinal = notExpanded('selectOrdinal');
export const select = notExpanded('select');
export const num = notExpanded('num');
export const date = notExpanded('date');
export const Trans = notExpanded('Trans');
