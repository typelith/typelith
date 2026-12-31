# Lapis + i18n Multi-Macro: Custom Theme, Fonts, Icons, t`...` + <Trans> & $finalize

```tsx
// @proves: lapis-compiler (with custom lith.theme.ts, mono font, icons, aria) and @typelith/i18n run together in one t2-macro pass and synthesize @lapisui/compiler:src/lith-macro.ts$finalize registering compiled style tables, fonts, icons, and class literal IDs.
// @macro: lapis+i18n
// @module: @lapisui/compiler:src/lith-macro.ts$finalize
// @hir-require: registerStyles
// @hir-require: registerClassLiterals
// @hir-require: registerFont
// @hir-require: registerIcons
// @file: lith.theme.ts
export default {
  colors: { brand: "#2563eb" },
  radius: { card: "12px" },
};
// @file: locales/zh.po
msgid "Hello {user}, {count, plural, one {# item} other {# items}}"
msgstr "你好 {user}，{count, plural, other {# 项}}"

msgid "Open <0>guide</0>"
msgstr "打开<0>指南</0>"
// @file: main.tsx

import { View, Text, Icon, a11y } from "@lapisui/core";
import type { Child } from "@lapisui/core";
import { t, plural, Trans } from "@typelith/i18n/macro";

export function Greeting(user: string, count: number): Child {
  const msg = t`Hello ${user}, ${plural(count, { one: "# item", other: "# items" })}`;
  return (
    <View class="p-4 bg-brand text-white rounded-card font-mono" use={[a11y({ label: "greeting" })]}>
      <Icon name="check" class="w-4 h-4" />
      <Text class="text-lg">{msg}</Text>
      <Trans>Open <Text class="font-bold">guide</Text></Trans>
    </View>
  );
}
```
