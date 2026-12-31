/**
 * `a11y({...})`: role, aria-* and focusability as an attachment instead of element props.
 * It writes the same attribute names and values the element props wrote (A11Y_KEYS, command-ids.ts), so the semantics core and the
 * AccessKit tree read the same attribute table.
 *
 * Reactivity: a getter (`get checked() { return on.value }`) is reactive, a plain value is static. Each key the options object has gets
 * its own binding; a binding whose first read tracks no signal keeps no effect (bindingEffect).
 *
 * Layers: every `a11y()` on an element is one layer, in the order the attachments ran (the order of the `use` list). For each
 * attribute the last layer that gives a value other than `undefined` wins; when a layer goes away (its scope is disposed: the `use`
 * list reruns, the element unmounts, a hot refresh) its keys are recomputed and an attribute no layer gives any more is removed.
 */
import { atCaller, a11y as a11yMacro } from '#macros';
import { bindingEffect, defer, Scope } from '../signals/core.js';
import type { Element } from '../dom/dom-types.js';
import { leaving, type Attachment } from '../runtime/attachments.js';
import { getElementBinding, attributeText } from '../runtime/runtime.js';
import { A11Y_KEYS } from '../dom/command-ids.js';
import { attrId, attrName, attrIsAria, ATTR_DISABLED } from '../dom/attr-ids.js';
import type { AriaRole } from './aria.js';

type Bool = boolean;
type Tristate = boolean | 'mixed';
/** The options of `a11y()`: `role`, `tabIndex`, `autofocus`, `disabled` and the aria attributes without their `aria-` prefix. */
export interface A11yOptions {
  role?: AriaRole | undefined;
  /** true: really disabled (not focusable, not activated, the disabled: variant, AccessKit disabled); 'focusable': aria-disabled only
   *  (stays in the Tab order, not activated; composite widgets such as menu items and tabs). */
  disabled?: boolean | 'focusable' | undefined;
  tabIndex?: number | undefined;
  /** Focus the element once when the attachment runs (not reactive). */
  autofocus?: boolean | undefined;
  label?: string | undefined;
  activeDescendant?: string | undefined;
  atomic?: Bool | undefined;
  autoComplete?: 'none' | 'inline' | 'list' | 'both' | undefined;
  brailleLabel?: string | undefined;
  brailleRoleDescription?: string | undefined;
  busy?: Bool | undefined;
  checked?: Tristate | undefined;
  colCount?: number | undefined;
  colIndex?: number | undefined;
  colIndexText?: string | undefined;
  colSpan?: number | undefined;
  controls?: string | undefined;
  current?: Bool | 'page' | 'step' | 'location' | 'date' | 'time' | undefined;
  describedBy?: string | undefined;
  description?: string | undefined;
  details?: string | undefined;
  dropEffect?: string | undefined;
  errorMessage?: string | undefined;
  expanded?: Bool | undefined;
  flowTo?: string | undefined;
  grabbed?: Bool | undefined;
  hasPopup?: Bool | 'menu' | 'listbox' | 'tree' | 'grid' | 'dialog' | undefined;
  hidden?: Bool | undefined;
  invalid?: Bool | 'grammar' | 'spelling' | undefined;
  keyShortcuts?: string | undefined;
  labelledBy?: string | undefined;
  level?: number | undefined;
  live?: 'off' | 'polite' | 'assertive' | undefined;
  modal?: Bool | undefined;
  multiLine?: Bool | undefined;
  multiSelectable?: Bool | undefined;
  orientation?: 'horizontal' | 'vertical' | undefined;
  owns?: string | undefined;
  placeholder?: string | undefined;
  posInSet?: number | undefined;
  pressed?: Tristate | undefined;
  readOnly?: Bool | undefined;
  /** Space-separated tokens: additions, removals, text, all (default "additions text"). */
  relevant?: string | undefined;
  required?: Bool | undefined;
  roleDescription?: string | undefined;
  rowCount?: number | undefined;
  rowIndex?: number | undefined;
  rowIndexText?: string | undefined;
  rowSpan?: number | undefined;
  selected?: Bool | undefined;
  setSize?: number | undefined;
  sort?: 'none' | 'ascending' | 'descending' | 'other' | undefined;
  valueMax?: number | undefined;
  valueMin?: number | undefined;
  valueNow?: number | undefined;
  valueText?: string | undefined;
}
type Value = string | number | boolean | undefined;

const ATTR_ARIA_DISABLED = attrId('aria-disabled');
/** Attribute ids of the table keys, resolved once. */
const K = {
  role: attrId(A11Y_KEYS.role), tabIndex: attrId(A11Y_KEYS.tabIndex), label: attrId(A11Y_KEYS.label),
  activeDescendant: attrId(A11Y_KEYS.activeDescendant), atomic: attrId(A11Y_KEYS.atomic), autoComplete: attrId(A11Y_KEYS.autoComplete),
  brailleLabel: attrId(A11Y_KEYS.brailleLabel), brailleRoleDescription: attrId(A11Y_KEYS.brailleRoleDescription), busy: attrId(A11Y_KEYS.busy),
  checked: attrId(A11Y_KEYS.checked), colCount: attrId(A11Y_KEYS.colCount), colIndex: attrId(A11Y_KEYS.colIndex),
  colIndexText: attrId(A11Y_KEYS.colIndexText), colSpan: attrId(A11Y_KEYS.colSpan), controls: attrId(A11Y_KEYS.controls),
  current: attrId(A11Y_KEYS.current), describedBy: attrId(A11Y_KEYS.describedBy), description: attrId(A11Y_KEYS.description),
  details: attrId(A11Y_KEYS.details), dropEffect: attrId(A11Y_KEYS.dropEffect), errorMessage: attrId(A11Y_KEYS.errorMessage),
  expanded: attrId(A11Y_KEYS.expanded), flowTo: attrId(A11Y_KEYS.flowTo), grabbed: attrId(A11Y_KEYS.grabbed), hasPopup: attrId(A11Y_KEYS.hasPopup),
  hidden: attrId(A11Y_KEYS.hidden), invalid: attrId(A11Y_KEYS.invalid), keyShortcuts: attrId(A11Y_KEYS.keyShortcuts),
  labelledBy: attrId(A11Y_KEYS.labelledBy), level: attrId(A11Y_KEYS.level), live: attrId(A11Y_KEYS.live), modal: attrId(A11Y_KEYS.modal),
  multiLine: attrId(A11Y_KEYS.multiLine), multiSelectable: attrId(A11Y_KEYS.multiSelectable), orientation: attrId(A11Y_KEYS.orientation),
  owns: attrId(A11Y_KEYS.owns), placeholder: attrId(A11Y_KEYS.placeholder), posInSet: attrId(A11Y_KEYS.posInSet), pressed: attrId(A11Y_KEYS.pressed),
  readOnly: attrId(A11Y_KEYS.readOnly), relevant: attrId(A11Y_KEYS.relevant), required: attrId(A11Y_KEYS.required),
  roleDescription: attrId(A11Y_KEYS.roleDescription), rowCount: attrId(A11Y_KEYS.rowCount), rowIndex: attrId(A11Y_KEYS.rowIndex),
  rowIndexText: attrId(A11Y_KEYS.rowIndexText), rowSpan: attrId(A11Y_KEYS.rowSpan), selected: attrId(A11Y_KEYS.selected),
  setSize: attrId(A11Y_KEYS.setSize), sort: attrId(A11Y_KEYS.sort), valueMax: attrId(A11Y_KEYS.valueMax), valueMin: attrId(A11Y_KEYS.valueMin),
  valueNow: attrId(A11Y_KEYS.valueNow), valueText: attrId(A11Y_KEYS.valueText),
};

/** What one a11y() gives; `scope` is where it was attached. A later one has the greater `order`, the element's own attributes 0. */
class Layer { constructor(public order: number, readonly scope: Scope | undefined) {} }
/** One layer's value for one attribute: `has` false while the layer gives `undefined`. */
class Entry { has = false; text: string | null = null; constructor(readonly layer: Layer, readonly attr: number) {} }
/** The a11y layers of one element: per attribute, the entries in layer order, and what was written. */
class Layers {
  readonly entries: Entry[] = [];
  /** The text each attribute has from these layers (absent: not written or removed). */
  readonly written = new Map<number, string>();
  /** Ids that add to the description, whatever the layers say (describe()). */
  readonly described: string[] = [];
  readonly base = new Layer(0, undefined);
  constructor(readonly element: Element) {}
  entry(layer: Layer, attr: number): Entry {
    let at = this.entries.length;
    for (let k = 0; k < this.entries.length; k++) {
      const e = this.entries[k]!;
      if (e.layer === layer && e.attr === attr) return e;
      if (e.layer.order > layer.order) { at = k; break; }
    }
    const created = new Entry(layer, attr);
    this.entries.splice(at, 0, created);
    return created;
  }
  /** The winner of `attr` (the last layer with a value), written when it changed. The name is one thing: `label` and `labelledBy` are
   *  decided together, by the last layer that gives either (a part's default `labelledBy` gives way to the user's `label`). */
  update(attr: number): void {
    if (attr === K.label || attr === K.labelledBy) {
      let layer: Layer | null = null;
      for (const e of this.entries) if ((e.attr === K.label || e.attr === K.labelledBy) && e.has) layer = e.layer;
      this.write(K.label, layer); this.write(K.labelledBy, layer);
      return;
    }
    this.write(attr, undefined);
  }
  /** Write `attr` from layer `only` (null: none, undefined: the last layer with a value) when its text changed (null: absent). */
  private write(attr: number, only: Layer | null | undefined): void {
    let text: string | null = null;
    for (const e of this.entries) if (e.attr === attr && e.has && (only === undefined || e.layer === only)) text = e.text;
    if (attr === K.describedBy && this.described.length > 0) text = [...new Set([...(text ?? '').split(' ').filter(id => id !== ''), ...this.described])].join(' ');
    const previous = this.written.get(attr) ?? null;
    if (previous === text) return;
    if (text === null) this.written.delete(attr); else this.written.set(attr, text);
    const { host, node } = getElementBinding(this.element);
    host.setAttrId(node, attr, text);
  }
  /** Remove a layer; `restore`: recompute its attributes (not when the element itself is going away). */
  drop(layer: Layer, restore: boolean): void {
    const touched: number[] = [];
    for (let k = this.entries.length - 1; k >= 0; k--) if (this.entries[k]!.layer === layer) { touched.push(this.entries[k]!.attr); this.entries.splice(k, 1); }
    if (restore) for (const attr of touched) this.update(attr);
  }
  /** Puts the layers of `scopes` into the order of those, after every other one. */
  order(scopes: readonly Scope[]): void {
    const layers = [...new Set(this.entries.map(e => e.layer))], sorted: Layer[] = [];
    for (const scope of scopes) for (const layer of layers) {
      let at = layer.scope;
      while (at !== undefined && at !== scope) at = at.parent;
      if (at === scope) sorted.push(layer);
    }
    if (sorted.every((layer, i) => i === 0 || sorted[i - 1]!.order < layer.order)) return;
    for (const layer of sorted) layer.order = nextLayer++;
    this.entries.sort((a, b) => a.layer.order - b.layer.order);
    for (const attr of new Set(this.entries.map(e => e.attr))) this.update(attr);
  }
}
const layers = new WeakMap<Element, Layers>();
/** Base element-prop values (Layer 0) recorded before any `a11y()` layer attaches to the element. */
const baseA11y = new WeakMap<Element, Map<number, string>>();
let nextLayer = 1;
/** After an element's `use` changed: the last of its attachments wins, whichever was attached first. `scopes`: theirs, in their order. */
export function orderA11y(element: Element, scopes: readonly Scope[]): void { layers.get(element)?.order(scopes); }

export function isLayeredA11yAttr(attr: number): boolean {
  return attr === K.role || attr === K.tabIndex || attr === K.label || attr === K.hidden || attr === ATTR_DISABLED;
}

/** Write a Layer-0 element attribute (`role`, `tabIndex`, `aria-label`, `aria-hidden`, `disabled`), cooperating with any `a11y()` layers. */
export function writeBaseA11y(element: Element, attr: number, text: string | null): void {
  const state = layers.get(element);
  if (state !== undefined) {
    const e = state.entry(state.base, attr);
    e.has = text !== null;
    e.text = text;
    state.update(attr);
    return;
  }
  let base = baseA11y.get(element);
  if (text === null) {
    base?.delete(attr);
  } else {
    if (base === undefined) { base = new Map<number, string>(); baseA11y.set(element, base); }
    base.set(attr, text);
  }
  const { host, node } = getElementBinding(element);
  host.setAttrId(node, attr, text);
}

function ensureLayers(element: Element): Layers {
  let state = layers.get(element);
  if (state !== undefined) return state;
  state = new Layers(element);
  const base = baseA11y.get(element);
  if (base !== undefined) {
    for (const [attr, text] of base) {
      const e = state.entry(state.base, attr);
      e.has = true;
      e.text = text;
      state.written.set(attr, text);
    }
    baseA11y.delete(element);
  }
  layers.set(element, state);
  return state;
}

/** One key of one layer: a binding that sets the layer's entry (`text` maps the value to the attribute text). */
function bind(state: Layers, layer: Layer, attr: number, read: () => Value): void {
  bindingEffect(() => {
    const v = read(), e = state.entry(layer, attr);
    e.has = v !== undefined;
    e.text = v === undefined ? null : attributeText(attrName(attr), v, attrIsAria(attr));
    state.update(attr);
  });
}
/** `disabled`: true / false set or clear the real `disabled`; 'focusable' sets aria-disabled="true" and clears the real one. A boolean
 *  leaves aria-disabled to the other layers (a part's 'focusable' state is not undone by a button's `disabled: false`). */
function bindDisabled(state: Layers, layer: Layer, read: () => boolean | 'focusable' | undefined): void {
  bindingEffect(() => {
    const v = read(), real = state.entry(layer, ATTR_DISABLED), aria = state.entry(layer, ATTR_ARIA_DISABLED);
    real.has = v !== undefined;
    aria.has = v === 'focusable';
    real.text = v === true ? '' : null;
    aria.text = v === 'focusable' ? 'true' : null;
    state.update(ATTR_DISABLED); state.update(ATTR_ARIA_DISABLED);
  });
}

/** Adds the element `id` to what describes `element` until the current scope ends; the descriptions it has otherwise stay. */
export function describe(element: Element, id: string): void {
  const s = ensureLayers(element), own = Scope.current();
  s.described.push(id);
  s.update(K.describedBy);
  defer(() => {
    s.described.splice(s.described.indexOf(id), 1);
    if (!leaving(own)) s.update(K.describedBy);
  });
}

export function a11y<E extends Element = Element>(o: A11yOptions): Attachment<E> {
  if (atCaller) return a11yMacro(o) as Attachment<E>;
  return (element: E): void => {
    const s = ensureLayers(element), own = Scope.current(), layer = new Layer(nextLayer++, own);
    defer(() => s.drop(layer, !leaving(own)));
    if ('role' in o) bind(s, layer, K.role, () => o.role);
    if ('disabled' in o) bindDisabled(s, layer, () => o.disabled);
    if ('tabIndex' in o) bind(s, layer, K.tabIndex, () => o.tabIndex);
    if ('label' in o) bind(s, layer, K.label, () => o.label);
    if ('activeDescendant' in o) bind(s, layer, K.activeDescendant, () => o.activeDescendant);
    if ('atomic' in o) bind(s, layer, K.atomic, () => o.atomic);
    if ('autoComplete' in o) bind(s, layer, K.autoComplete, () => o.autoComplete);
    if ('brailleLabel' in o) bind(s, layer, K.brailleLabel, () => o.brailleLabel);
    if ('brailleRoleDescription' in o) bind(s, layer, K.brailleRoleDescription, () => o.brailleRoleDescription);
    if ('busy' in o) bind(s, layer, K.busy, () => o.busy);
    if ('checked' in o) bind(s, layer, K.checked, () => o.checked);
    if ('colCount' in o) bind(s, layer, K.colCount, () => o.colCount);
    if ('colIndex' in o) bind(s, layer, K.colIndex, () => o.colIndex);
    if ('colIndexText' in o) bind(s, layer, K.colIndexText, () => o.colIndexText);
    if ('colSpan' in o) bind(s, layer, K.colSpan, () => o.colSpan);
    if ('controls' in o) bind(s, layer, K.controls, () => o.controls);
    if ('current' in o) bind(s, layer, K.current, () => o.current);
    if ('describedBy' in o) bind(s, layer, K.describedBy, () => o.describedBy);
    if ('description' in o) bind(s, layer, K.description, () => o.description);
    if ('details' in o) bind(s, layer, K.details, () => o.details);
    if ('dropEffect' in o) bind(s, layer, K.dropEffect, () => o.dropEffect);
    if ('errorMessage' in o) bind(s, layer, K.errorMessage, () => o.errorMessage);
    if ('expanded' in o) bind(s, layer, K.expanded, () => o.expanded);
    if ('flowTo' in o) bind(s, layer, K.flowTo, () => o.flowTo);
    if ('grabbed' in o) bind(s, layer, K.grabbed, () => o.grabbed);
    if ('hasPopup' in o) bind(s, layer, K.hasPopup, () => o.hasPopup);
    if ('hidden' in o) bind(s, layer, K.hidden, () => o.hidden);
    if ('invalid' in o) bind(s, layer, K.invalid, () => o.invalid);
    if ('keyShortcuts' in o) bind(s, layer, K.keyShortcuts, () => o.keyShortcuts);
    if ('labelledBy' in o) bind(s, layer, K.labelledBy, () => o.labelledBy);
    if ('level' in o) bind(s, layer, K.level, () => o.level);
    if ('live' in o) bind(s, layer, K.live, () => o.live);
    if ('modal' in o) bind(s, layer, K.modal, () => o.modal);
    if ('multiLine' in o) bind(s, layer, K.multiLine, () => o.multiLine);
    if ('multiSelectable' in o) bind(s, layer, K.multiSelectable, () => o.multiSelectable);
    if ('orientation' in o) bind(s, layer, K.orientation, () => o.orientation);
    if ('owns' in o) bind(s, layer, K.owns, () => o.owns);
    if ('placeholder' in o) bind(s, layer, K.placeholder, () => o.placeholder);
    if ('posInSet' in o) bind(s, layer, K.posInSet, () => o.posInSet);
    if ('pressed' in o) bind(s, layer, K.pressed, () => o.pressed);
    if ('readOnly' in o) bind(s, layer, K.readOnly, () => o.readOnly);
    if ('relevant' in o) bind(s, layer, K.relevant, () => o.relevant);
    if ('required' in o) bind(s, layer, K.required, () => o.required);
    if ('roleDescription' in o) bind(s, layer, K.roleDescription, () => o.roleDescription);
    if ('rowCount' in o) bind(s, layer, K.rowCount, () => o.rowCount);
    if ('rowIndex' in o) bind(s, layer, K.rowIndex, () => o.rowIndex);
    if ('rowIndexText' in o) bind(s, layer, K.rowIndexText, () => o.rowIndexText);
    if ('rowSpan' in o) bind(s, layer, K.rowSpan, () => o.rowSpan);
    if ('selected' in o) bind(s, layer, K.selected, () => o.selected);
    if ('setSize' in o) bind(s, layer, K.setSize, () => o.setSize);
    if ('sort' in o) bind(s, layer, K.sort, () => o.sort);
    if ('valueMax' in o) bind(s, layer, K.valueMax, () => o.valueMax);
    if ('valueMin' in o) bind(s, layer, K.valueMin, () => o.valueMin);
    if ('valueNow' in o) bind(s, layer, K.valueNow, () => o.valueNow);
    if ('valueText' in o) bind(s, layer, K.valueText, () => o.valueText);
    if (o.autofocus === true) element.focus();
  };
}
