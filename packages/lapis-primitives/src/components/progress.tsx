import { type Child, type ViewProps as BaseViewProps } from '@lapisui/core';
import { renderPart } from './shared.js';
export interface ProgressProps extends ViewProps { value?: number; max?: number }
export function Progress(p: ProgressProps): Child {
  const max = (): number => p.max !== undefined && p.max > 0 ? p.max : 100;
  const value = (): number | undefined => p.value === undefined ? undefined : Math.max(0, Math.min(max(), p.value));
  const dataState = (): string => value() === undefined ? 'indeterminate' : value() === max() ? 'complete' : 'loading';
  const base = { role: 'progressbar' as const }, state = { valueMin: 0, get valueMax() { return max(); }, get valueNow() { return value(); } };
  return renderPart('view', p, { base, state, attrs: [['data-state', dataState]] });
}
type ViewProps = BaseViewProps & import('./shared.js').Delegation;
