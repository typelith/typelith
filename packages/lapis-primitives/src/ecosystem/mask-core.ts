/** The native mask pipeline (no DOM): shared by the native entry and by the Web entry on non-DOM hosts. */
import type { MaskActionType, MaskElementState, MaskOptions, MaskPattern } from './mask.js';

/** Typed characters laid onto a per-character mask: fixed strings are inserted (a typed copy is consumed), RegExp slots take the next
 *  matching character; it stops at the first slot without input. The caret maps to the same count of consumed input characters. */
export function conform(raw: string, pattern: readonly (string | RegExp)[], caret: number): MaskElementState {
  let out = '', i = 0, at = -1;
  for (const slot of pattern) {
    if (i >= raw.length) break;
    if (typeof slot === 'string') { out += slot; if (raw[i] === slot) i++; }
    else {
      while (i < raw.length && !slot.test(raw[i]!)) i++;
      if (i >= raw.length) break;
      out += raw[i++];
    }
    if (at < 0 && i >= caret) at = out.length;
  }
  const position = at < 0 ? out.length : at;
  return { value: out, selection: [position, position] };
}
/** The edit that made `after` from `before`: the range of `before` it replaced, and with what (it left the caret at its end). Undefined
 *  when no such edit did. */
function editOf(before: MaskElementState, after: MaskElementState): { start: number; end: number; text: string } | undefined {
  const caret = after.selection[1], most = Math.min(before.selection[0], caret);
  let start = 0;
  while (start < most && before.value[start] === after.value[start]) start++;
  const end = before.value.length - (after.value.length - caret);
  if (end < start || before.value.slice(end) !== after.value.slice(caret)) return undefined;
  const text = after.value.slice(start, caret);
  return text === '' && start === end ? undefined : { start, end, text };
}
/** One step: the state before the input, the raw state after it → the masked state (the `before` state when a RegExp mask rejects it).
 *  As in @maskito/core, a preprocessor gets the state before the input, with the range it replaces selected, and the text for it. */
export function applyMask(options: MaskOptions, before: MaskElementState, after: MaskElementState): MaskElementState {
  const edit = editOf(before, after);
  const kind: MaskActionType = edit === undefined ? 'validation' : edit.text !== '' ? 'insert' : edit.start < before.selection[0] || before.selection[0] < before.selection[1] ? 'deleteBackward' : 'deleteForward';
  let state: MaskElementState = edit === undefined ? after : { value: before.value, selection: [edit.start, edit.end] }, data = edit?.text ?? '';
  for (const pre of options.preprocessors ?? []) { const next = pre({ elementState: state, data }, kind); state = next.elementState; data = next.data ?? data; }
  if (edit !== undefined || data !== '') {
    const [start, end] = state.selection, caret = start + data.length;
    state = { value: state.value.slice(0, start) + data + state.value.slice(end), selection: [caret, caret] };
  }
  const pattern: MaskPattern = options.mask;
  if (pattern instanceof RegExp) { if (!pattern.test(state.value)) return before; }
  else state = conform(state.value, pattern, state.selection[1]);
  for (const post of options.postprocessors ?? []) state = post(state, before);
  return state;
}
