import type { Child, Element } from '@lapisui/core';
import { childText } from '@lapisui/core/bridge';
import { defer, signal } from '@lapisui/core/signals';
import { Controllable, uid } from './shared.js';
import { rovingFocus, typeaheadSearch, type RovingFocus } from './behaviors.js';

interface PopupProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
}

export class PopupState<P extends PopupProps, F extends string> {
  readonly open: Controllable<boolean>;
  readonly contentId: string;
  readonly triggerId: string;
  /** The trigger's id while it is mounted: the content is labelled by it. */
  readonly label = signal<string | undefined>(undefined);
  readonly controls = signal<string | undefined>(undefined);
  readonly trigger = signal<Element | undefined>(undefined);
  constructor(readonly props: P, prefix: string, public focus: F) {
    this.contentId = uid(prefix);
    this.triggerId = uid(prefix + '-trigger');
    this.open = new Controllable(() => props.open, props.defaultOpen ?? false, () => props.onOpenChange);
  }
  show(focus: F): void {
    if (this.props.disabled) return;
    this.focus = focus;
    this.open.set(true);
  }
}

/** The text among the children: strings, numbers and what reactive children show now. */
export function textOf(children: unknown): string {
  return childText(children as Child);
}

export class PopupList {
  readonly roving: RovingFocus;
  readonly items = new Map<Element, { value: string | undefined; label: () => string; disabled: () => boolean }>();
  private typingNow: () => boolean = () => false;
  typing(): boolean { return this.typingNow(); }
  constructor(loop: boolean) {
    this.roving = rovingFocus({ orientation: 'vertical', loop, skip: item => this.items.get(item)?.disabled() ?? false });
  }
  search() {
    const search = typeaheadSearch(() => this.roving.items().map(item => [item, this.items.get(item)?.label() ?? ''] as const));
    this.typingNow = search.typing;
    return search.attach;
  }
  register(label: () => string, disabled: () => boolean, value?: string) {
    return (element: Element): void => {
      this.items.set(element, { label, disabled, value });
      defer(() => { this.items.delete(element); });
    };
  }
}
