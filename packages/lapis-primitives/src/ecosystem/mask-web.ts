/** #mask, Web entry: @maskito/core directly on the DOM input. A non-DOM host (the testing host) uses the native pipeline. */
import { Maskito } from '@maskito/core';
import type { MaskitoOptions } from '@maskito/core';
import { defer } from '@lapisui/core/signals';
import type { Element } from '@lapisui/core';
import { isDomInput } from './dom-web.js';
import type { MaskOptions } from './mask.js';
import { startMask as startHosted } from './mask-native.js';

export function maskitoOptions(options: MaskOptions): MaskitoOptions {
  return {
    mask: options.mask instanceof RegExp ? options.mask : [...options.mask],
    preprocessors: [...options.preprocessors ?? []] as NonNullable<MaskitoOptions['preprocessors']>,
    postprocessors: [...options.postprocessors ?? []] as NonNullable<MaskitoOptions['postprocessors']>,
  };
}
export function startMask(element: Element, options: MaskOptions): void {
  if (!isDomInput(element)) { startHosted(element, options); return; }
  const maskito = new Maskito(element, maskitoOptions(options));
  defer(() => maskito.destroy());
}
