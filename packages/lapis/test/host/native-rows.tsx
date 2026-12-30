import { Show, Text, type Child, type Element } from '@lapisui/core';
import type { ReadonlySignal } from '@lapisui/core/signals';

function Rows<T extends object>(p: { each: T[]; children: (item: ReadonlySignal<T>) => Child }): Child {
  return <Show when={p.each[0]}>{p.children}</Show>;
}

export function rowView(rows: ReadonlySignal<{ label: string }[]>, mark: (el: Element) => void): Child {
  return <Rows each={rows.value}>{row => <Text ref={mark}>{row.value.label}</Text>}</Rows>;
}
