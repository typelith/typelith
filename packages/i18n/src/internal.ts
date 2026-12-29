// Entry referenced by macro output and collection modules (not a public API): call sites t → message, msg → descriptor; catalog message functions use the formatting helpers.
export { message, messageByKey, register, registerKeys, resolveKey, translate, MessageDescriptor } from './runtime.js';
export type { MessageFn, Catalog, CatalogLoader } from './runtime.js';
export { formatNumber, formatDate, pluralCategory } from './format.js';
import { MessageDescriptor, resolveKey } from './runtime.js';

/** Result of msg`…`. */
export function descriptor(id: number, s: readonly string[], n: readonly number[], sNames: readonly string[], nNames: readonly string[]): MessageDescriptor {
  return new MessageDescriptor(id, s, n, sNames, nNames);
}

/** Result of msg`…` (the dense id is looked up by the message key registered in finalize). */
export function descriptorByKey(key: string, s: readonly string[], n: readonly number[], sNames: readonly string[], nNames: readonly string[]): MessageDescriptor {
  return new MessageDescriptor(resolveKey(key), s, n, sNames, nNames);
}

/** Value of date(d): milliseconds. */
export function time(d: Date | number): number {
  return typeof d === 'number' ? d : d.getTime();
}
export { rich, plain } from './rich.js';
export type { RichElement, Child } from './rich.js';
