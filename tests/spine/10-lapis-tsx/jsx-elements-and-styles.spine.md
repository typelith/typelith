# Lapis TSX Macro: Intrinsic JSX Elements, Style Compiler & Dynamic Regions

```tsx
// @proves: lapis-compiler lowers intrinsic <View>/<Text>/<> JSX elements into zero-props hostElement commands, precompiles static utility classes to setClassStyle IDs, and wraps reactive children in expression() thunks with zero TK_JSX_* surviving in HIR.
// @macro: lapis
// @tir-require: TK_JSX_ELEM
// @hir-forbid: TK_JSX_ELEM
// @hir-forbid: TK_JSX_FRAG
// @hir-require: hostElement
// @hir-require: setClassStyle
// @hir-require: expression

import { View, Text } from "@lapisui/core";
import type { Child } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";

export function renderCard(label: string, widthPx: number, onTap: () => void): Child {
  const count = signal(1);
  return (
    <View
      class="p-4 flex gap-2 hover:opacity-80"
      style={{ width: widthPx }}
      onClick={onTap}
    >
      <Text class="text-sm font-bold">{label}</Text>
      <>
        <Text>{count.value}</Text>
      </>
    </View>
  );
}
```
