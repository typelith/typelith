// Attribute predicates live in PRED_BY_ATTR rows keyed by attribute id; an update recomputes only its own attribute's bits.
import * as Dom from '../../src/host/native/session.js';
import { attrId, ATTR_DATA_STATE } from '../../src/dom/attr-ids.js';
import { disposeNativeSession } from '../../src/host/native/native.js';

function equal<T>(actual: T, expected: T, what: string): void {
  if (actual !== expected) throw new Error(what + ': expected ' + String(expected) + ', got ' + String(actual));
}
const BUSY = 1 << 12, ACTIVE = 1 << 13, PRESSED = 1 << 14, OPENED = 1 << 15;
export function run(): void {
  // bit 12 aria-busy=true, 13 data-active (presence), 14 aria-pressed=true, 15 data-kind=open; data-state values open (1) / closed (2)
  Dom.registerAttrVariants(['aria-busy=true', 'data-active', 'aria-pressed=true', 'data-kind=open'], ['open', 'closed']);
  const n = Dom.createElement(1);
  const attrs = (): number => Dom.nodeState(n) & -4096;
  Dom.setAttribute(n, 'aria-busy', 'true');
  equal(attrs(), BUSY, 'aria-busy=true');
  Dom.setAttribute(n, 'data-active', '');
  equal(attrs(), BUSY | ACTIVE, 'data-active presence keeps aria-busy');
  Dom.setAttribute(n, 'aria-busy', 'false');
  equal(attrs(), ACTIVE, 'aria-busy=false clears only its own bit');
  Dom.setAttributeId(n, attrId('aria-pressed'), 'true');
  equal(attrs(), ACTIVE | PRESSED, 'by id');
  Dom.setAttribute(n, 'data-kind', 'closed');
  equal(attrs(), ACTIVE | PRESSED, 'data-kind=closed matches nothing');
  Dom.setAttribute(n, 'data-kind', 'open');
  equal(attrs(), ACTIVE | PRESSED | OPENED, 'data-kind=open');
  // an attribute no variant names touches no bit
  Dom.setAttribute(n, 'data-other', 'x');
  equal(attrs(), ACTIVE | PRESSED | OPENED, 'unnamed attribute');
  Dom.setAttribute(n, 'data-active', null);
  equal(attrs(), PRESSED | OPENED, 'removal');
  // data-state takes no bit (plan S6.2 (b)); the attribute itself is still stored by id
  Dom.setAttributeId(n, ATTR_DATA_STATE, 'open');
  equal(attrs(), PRESSED | OPENED, 'data-state takes no bit');
  equal(Dom.getAttribute(n, 'data-state'), 'open', 'getAttribute by name of an id write');
  equal(Dom.getAttribute(n, 'data-other'), 'x', 'interned attribute');
  equal(Dom.getAttribute(n, 'aria-busy'), 'false', 'value kept');
  // a later registration (a run-time class string added predicates) rebuilds the rows
  Dom.registerAttrVariants(['data-other=x'], []);
  equal(attrId('data-other') >= 70, true, 'custom names are interned after the fixed ids');
  equal(attrs(), BUSY, 'a node that has the attribute already gets the bit of the new predicate');
  Dom.setAttribute(n, 'data-other', 'y');
  Dom.setAttribute(n, 'data-other', 'x');
  equal(attrs() & BUSY, BUSY, 'the rebuilt row: data-other=x is bit 12');
  Dom.remove(n);
  disposeNativeSession();
}
