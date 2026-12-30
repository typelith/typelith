# Lapis TSX Macro: Keyed Component Calls, Lazy Props Destructuring & Spread

```tsx
// @proves: lapis-compiler lowers component JSX sites with key and spread attributes into getter-backed macro props classes, and m3-inline inlines lazy signal prop reads directly into the component body while preserving __rt_objectRest for ...rest.
// @macro: lapis
// @tir-require: TK_JSX_ELEM
// @hir-forbid: TK_JSX_ELEM
// @hir-forbid: TK_JSX_SPREAD
// @mir-require: $obj$macro
// @mir-require: __rt_objectRest

import { View, Text } from "@lapisui/core";
import type { Child } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";

interface BadgeProps {
  title: string;
  count?: number | undefined;
  tone?: string | undefined;
}

function Badge({ title, count = 0, ...rest }: BadgeProps): Child {
  return (
    <View class="p-2">
      <Text>{title}</Text>
      <Text>{count}</Text>
      <Text>{rest.tone ?? "neutral"}</Text>
    </View>
  );
}

export function mountBadge(base: BadgeProps): Child {
  const live = signal(5);
  return <Badge key="b1" {...base} count={live.value} />;
}
```
