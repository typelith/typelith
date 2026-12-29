// Web runtime spread merge: the Web JSX transform merges
// `<X {...a} {...b} c={x} />` at run time. Native lowers spreads by static keys instead, so this module is Web only.
import { COMMON_ATTRS, ELEMENT_ATTRS, type ELEMENT_KINDS } from '../dom/command-ids.js';
/**
 * A props object over `sources` that stays live: each key the sources have reads, at access time, the last source that has the key
 * (`key in s`; an explicit `label={undefined}` after a spread overrides the spread's value with `undefined`, matching standard JSX and
 * the native macro), so getters (reactive props) are not snapshotted the way an object spread would.
 */
export function mergeProps<T extends object>(...sources: (T | undefined | null)[]): T {
  const merged = {} as T;
  const seen = new Set<PropertyKey>();
  for (let i = sources.length - 1; i >= 0; i--) {
    const source = sources[i];
    if (source == null) continue;
    for (const key of Reflect.ownKeys(source)) {
      if (seen.has(key)) continue;
      seen.add(key);
      Object.defineProperty(merged, key, {
        enumerable: true,
        configurable: true,
        get(): unknown {
          for (let k = sources.length - 1; k >= 0; k--) {
            const s = sources[k];
            if (s != null && key in s) return Reflect.get(s, key);
          }
          return undefined;
        },
      });
    }
  }
  return merged;
}

/** `...rest` of destructured props, spread into JSX: the keys of `source` without `omitted`, each read at access time. */
export function restProps(source: object, omitted: readonly string[]): object {
  const rest = {};
  for (const key of Reflect.ownKeys(source)) {
    if (typeof key === 'string' && omitted.includes(key)) continue;
    Object.defineProperty(rest, key, { enumerable: true, configurable: true, get: () => Reflect.get(source, key) });
  }
  return rest;
}

const accepted = new Map<string, ReadonlySet<string>>();
/**
 * A built-in element's props over `sources` (`<View {...a} role={r} />` on the Web): the keys the element takes
 * (command-ids.ts COMMON_ATTRS / ELEMENT_ATTRS, children, partAttributes, key) and data-* (accessibility is a11y() in `use`), each read at access time from the
 * last source that has the key (`k in s`; an attribute written after a spread wins even when it is undefined), the same precedence as
 * the native macro's `'k' in src` chain. The other keys stay out, as natively, so a component's own props (Select.Item's `value`,
 * Form's `onSubmit`) never reach the element.
 */
export function hostProps(kind: (typeof ELEMENT_KINDS)[number], ...given: (object | undefined | null)[]): object {
  // a direct call's `htmlAttributes` ([name, read] pairs) are that source's data-* props, so a later source still wins
  const sources: (object | undefined | null)[] = [];
  for (const source of given) {
    sources.push(source);
    const html = source == null ? undefined : (source as { htmlAttributes?: readonly (readonly [string, () => unknown])[] }).htmlAttributes;
    if (html === undefined) continue;
    const attributes = {};
    for (const [name, read] of html) Object.defineProperty(attributes, name, { enumerable: true, configurable: true, get: read });
    sources.push(attributes);
  }
  let keys = accepted.get(kind);
  if (keys === undefined) accepted.set(kind, keys = new Set([...COMMON_ATTRS, ...ELEMENT_ATTRS[kind], 'children', 'partAttributes', 'key']));
  const props = {};
  const seen = new Set<PropertyKey>();
  for (const source of sources) {
    if (source == null) continue;
    for (const key of Reflect.ownKeys(source)) {
      if (seen.has(key) || typeof key !== 'string' || !(keys.has(key) || key.startsWith('data-'))) continue;
      seen.add(key);
      Object.defineProperty(props, key, {
        enumerable: true,
        configurable: true,
        get(): unknown {
          for (let k = sources.length - 1; k >= 0; k--) {
            const s = sources[k];
            if (s != null && key in s) return Reflect.get(s, key);
          }
          return undefined;
        },
      });
    }
  }
  return props;
}
