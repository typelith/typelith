/**
 * mask(): dynamic input formatting with the first-order @maskito/core interface (mask, preprocessors, postprocessors)
 * as an attachment for an Input. It sits beside lapis' synchronous fixed-length `filter`s (EditCore), it does not replace them.
 * - Web (`#mask` default): @maskito/core directly, in beforeinput; destroyed with the attachment.
 * - Native: after each input that is not part of an IME composition, the pipeline runs on the new state and the result is written back
 *   only if the field still holds the value it read (the edit revision has not moved on); a composition is never rewritten.
 */
import { type Attachment, type Element } from '@lapisui/core';
import { startMask } from '#mask';

export interface MaskElementState { readonly value: string; readonly selection: readonly [number, number] }
export type MaskActionType = 'insert' | 'deleteBackward' | 'deleteForward' | 'validation';
export type MaskPreprocessor = (state: { elementState: MaskElementState; data: string }, actionType: MaskActionType) => { elementState: MaskElementState; data?: string };
export type MaskPostprocessor = (elementState: MaskElementState, initialElementState: MaskElementState) => MaskElementState;
/** A RegExp every intermediate value must match, or one entry per character: a fixed string or a RegExp for one typed character. */
export type MaskPattern = RegExp | readonly (string | RegExp)[];
export interface MaskOptions {
  mask: MaskPattern;
  preprocessors?: readonly MaskPreprocessor[];
  postprocessors?: readonly MaskPostprocessor[];
}
export function mask(options: MaskOptions): Attachment<Element> {
  return element => startMask(element, options);
}
export { mask as maskAttachment };
export { applyMask, conform } from './mask-core.js';
