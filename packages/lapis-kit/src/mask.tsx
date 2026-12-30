import { attachments, Input, type InputProps, type Child } from '@lapisui/core';
import { maskAttachment, type MaskOptions } from '@lapisui/primitives/mask';
import { inputVariants } from './recipes.js';
import { overridesOf } from './overrides.js';

export interface MaskedInputProps extends InputProps, MaskOptions {}
export function MaskedInput(p: MaskedInputProps): Child {
  const use = attachments(maskAttachment(p), p.use);
  return <Input {...p} class={inputVariants(p, overridesOf('Input'))} use={use} />;
}
export type { MaskOptions };
