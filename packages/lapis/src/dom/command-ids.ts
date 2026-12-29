// The integer numbering of the host commands: element kinds, events and
// fixed attribute names. lapis-compiler reads these tables at compile time and writes the numbers into the generated code as constants,
// the runtime (commands.ts, attr-ids.ts) reads the same tables, so the two sides cannot drift. Pure data: no state, no imports.
// Append only: a renumbering would silently change what already generated code means.

/** Element kinds of `hostElement(kind, …)`: the built-in elements (elements.ts). Retired kinds keep their number as a tombstone
 *  (there is no Button or Break host element): hostElement throws on the retired slot and the macro never writes it. */
export const ELEMENT_KINDS = ["view", "text", "retired:button", "image", "icon", "input", "textarea", "scroll", "retired:break", "link"] as const;
/** The tombstones of ELEMENT_KINDS. */
export const RETIRED_ELEMENT_KINDS: readonly string[] = ["retired:button", "retired:break"];
/** The lapis export of each kind (ELEMENT_NAMES[k] is ELEMENT_KINDS[k]): the Web JSX transform reads its imports by these names. */
export const ELEMENT_NAMES = ["View", "Text", "retired:Button", "Image", "Icon", "Input", "TextArea", "Scroll", "retired:Break", "Link"] as const;

/** Events of `listen(n, event, fn)`: the host events (contract.ts UiEventName). The recognised gestures are attachments (press()). */
export const COMMAND_EVENT_NAMES = [
  "click", "dblclick", "contextmenu", "focusin", "focusout", "pointerdown", "pointermove", "pointerup", "pointerenter", "pointerleave",
  "pointercancel", "keydown", "keyup", "focus", "blur", "wheel", "input", "change", "scroll", "load",
  "error", "beforeinput", "compositionstart", "compositionupdate", "compositionend", "selectionchange", "copy", "cut", "paste",
] as const;

/** The JSX handler prop of each event id (`onClick` → COMMAND_EVENT_NAMES[0], …); dblclick, contextmenu, focusin and focusout have no element
 *  prop (press(), contextMenu(), focusWithin() listen to them), so their names here are never an allowed attribute. */
export const EVENT_PROPS = [
  "onClick", "onDoubleClick", "onContextMenu", "onFocusIn", "onFocusOut", "onPointerDown", "onPointerMove", "onPointerUp", "onPointerEnter", "onPointerLeave",
  "onPointerCancel", "onKeyDown", "onKeyUp", "onFocus", "onBlur", "onWheel", "onInput", "onChange", "onScroll", "onLoad",
  "onError", "onBeforeInput", "onCompositionStart", "onCompositionUpdate", "onCompositionEnd", "onSelectionChange", "onCopy", "onCut", "onPaste",
] as const;

/** The fixed attribute names; the id of FIXED_ATTR_NAMES[k] is k (attr-ids.ts interns every other name after them). */
export const FIXED_ATTR_NAMES: readonly string[] = [
  "class", "id", "tabIndex", "keyboardAvoidance", "aria-label", "role", "disabled", "alt", "href", "name",
  "size", "value", "type", "placeholder", "readOnly", "maxLength", "rows", "horizontal", "defaultValue", "inputMode",
  "enterKeyHint", "autoComplete", "autoCapitalize", "passwordRules", "autoCorrect", "spellCheck", "filter", "clipPath", "clipRule", "src",
  "checked", "data-state", "data-disabled", "data-highlighted", "data-side", "data-orientation", "data-align", "data-active", "data-selected", "data-value",
  "aria-checked", "aria-disabled", "aria-expanded", "aria-hidden", "aria-pressed", "aria-selected", "aria-current", "aria-controls", "aria-labelledby", "aria-describedby",
  "aria-haspopup", "aria-modal", "aria-orientation", "aria-valuenow", "aria-valuemin", "aria-valuemax", "aria-valuetext", "aria-live", "aria-busy", "aria-invalid",
  "aria-required", "aria-readonly", "aria-multiselectable", "aria-level", "aria-posinset", "aria-setsize", "aria-activedescendant", "aria-autocomplete", "aria-roledescription", "aria-placeholder",
];

/** The props every built-in element takes (the JSX attribute allowlist): the native macro validates explicit
 *  attributes and forwards spread keys by these tables, the Web runtime's hostProps filters a spread the same way. With `children`
 *  (handled on its own) these are the 22 keys of BaseProps (types.ts). */
export const COMMON_ATTRS: readonly string[] = [
  "style", "use", "class", "ref", "id",
  "role", "tabIndex", "aria-label", "aria-hidden",
  "onClick", "onPointerDown", "onPointerMove", "onPointerUp", "onPointerEnter", "onPointerLeave", "onPointerCancel",
  "onKeyDown", "onKeyUp", "onFocus", "onBlur", "onWheel",
];
/** The props moved off the elements, and where they went (the macro's directed diagnostic). */
export const MOVED_ATTRS: Readonly<Record<string, string>> = {
  keyboardAvoidance: "use={[avoidKeyboard(mode)]}",
  onTap: "onClick (check event.detail !== 0 for pointer-only)", onDoubleTap: "use={[press({ onDoublePress })]}", onDoubleClick: "use={[press({ onDoublePress })]}",
  onLongPress: "use={[press({ onLongPress })]}", onContextMenu: "use={[contextMenu({ onOpen })]}",
  onFocusIn: "use={[focusWithin({ onFocusIn })]}", onFocusOut: "use={[focusWithin({ onFocusOut })]}",
  clipPath: "style={{ clipPath }}", clipRule: "style={{ clipRule }}",
};
const TEXT_FIELD_ATTRS: readonly string[] = [
  "defaultValue", "placeholder", "disabled", "readOnly", "maxLength", "autofocus",
  "inputMode", "enterKeyHint", "autoComplete", "autoCapitalize", "autoCorrect", "spellCheck",
  "passwordRules", "filter", "onInput", "onChange", "onBeforeInput",
  "onCompositionStart", "onCompositionUpdate", "onCompositionEnd", "onSelectionChange",
  "onCopy", "onCut", "onPaste",
];
/** The props of each element kind besides COMMON_ATTRS. */
export const ELEMENT_ATTRS: Readonly<Record<(typeof ELEMENT_KINDS)[number], readonly string[]>> = {
  view: [],
  text: [],
  "retired:button": [],
  image: ["src", "alt", "onLoad", "onError"],
  icon: ["name", "size"],
  input: ["value", "type", ...TEXT_FIELD_ATTRS],
  textarea: ["value", "rows", ...TEXT_FIELD_ATTRS],
  scroll: ["horizontal", "onScroll", "scrollX", "scrollY"],
  "retired:break": [],
  link: ["href", "disabled"],
};

/** `a11y({...})` options: option name → the attribute it writes. The aria names drop
 *  the `aria-` prefix and are camelCased at WAI-ARIA word boundaries; `disabled` (aria-disabled / disabled) and `autofocus` are
 *  not in the table. The runtime (a11y/attach.ts) and lapis-compiler's diagnostics read this one table. */
export const A11Y_KEYS = {
  role: "role", tabIndex: "tabIndex", label: "aria-label",
  activeDescendant: "aria-activedescendant", atomic: "aria-atomic", autoComplete: "aria-autocomplete", brailleLabel: "aria-braillelabel",
  brailleRoleDescription: "aria-brailleroledescription", busy: "aria-busy", checked: "aria-checked", colCount: "aria-colcount",
  colIndex: "aria-colindex", colIndexText: "aria-colindextext", colSpan: "aria-colspan", controls: "aria-controls", current: "aria-current",
  describedBy: "aria-describedby", description: "aria-description", details: "aria-details", dropEffect: "aria-dropeffect",
  errorMessage: "aria-errormessage", expanded: "aria-expanded", flowTo: "aria-flowto", grabbed: "aria-grabbed", hasPopup: "aria-haspopup",
  hidden: "aria-hidden", invalid: "aria-invalid", keyShortcuts: "aria-keyshortcuts", labelledBy: "aria-labelledby", level: "aria-level",
  live: "aria-live", modal: "aria-modal", multiLine: "aria-multiline", multiSelectable: "aria-multiselectable", orientation: "aria-orientation",
  owns: "aria-owns", placeholder: "aria-placeholder", posInSet: "aria-posinset", pressed: "aria-pressed", readOnly: "aria-readonly",
  relevant: "aria-relevant", required: "aria-required", roleDescription: "aria-roledescription", rowCount: "aria-rowcount",
  rowIndex: "aria-rowindex", rowIndexText: "aria-rowindextext", rowSpan: "aria-rowspan", selected: "aria-selected", setSize: "aria-setsize",
  sort: "aria-sort", valueMax: "aria-valuemax", valueMin: "aria-valuemin", valueNow: "aria-valuenow", valueText: "aria-valuetext",
} as const;

/** Host binding order shared by ElementView and native JSX. */
export const BindingSpec = {
  attributes: [
    "class", "id", "role", "tabIndex", "aria-label", "aria-hidden", "disabled", "alt", "href", "src", "name",
    "size", "value", "type", "placeholder", "readOnly", "maxLength", "rows",
    "horizontal", "defaultValue", "inputMode", "enterKeyHint", "autoComplete", "autoCapitalize", "passwordRules",
    "autoCorrect", "spellCheck", "filter",
  ],
  // The remaining ids are attachment-only (dblclick, contextmenu, focusin and focusout).
  events: [0, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28],
} as const;
