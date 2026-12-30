import { swipe, type SwipeOptions, type Child, type ViewProps as BaseViewProps } from '@lapisui/core';
import { renderPart } from './shared.js';
export function Swipeable(p: ViewProps & SwipeOptions): Child {
  const use = [swipe(p)];
  return renderPart('view', p, { use });
}
type ViewProps = BaseViewProps & import('./shared.js').Delegation;
