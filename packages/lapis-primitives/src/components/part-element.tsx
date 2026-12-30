// Keep default parts on the intrinsic JSX path so native builds emit host commands.
import { Input, Text, View, type Child, type ElementProps, type InputProps, type TextProps, type ViewProps } from '@lapisui/core';
import type { PartKind } from './shared.js';

type Attributes = Pick<ElementProps, 'partAttributes'>;
export function partElement(kind: PartKind, props: ElementProps): Child {
  if (kind === 'input') return <Input {...props as InputProps & Attributes} />;
  if (kind === 'text') return <Text {...props as TextProps & Attributes} />;
  return <View {...props as ViewProps & Attributes} />;
}
