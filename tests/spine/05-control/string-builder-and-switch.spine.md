# Control & Strings: Loop String Builder, Tagged Template & Dense Switch

```ts
// @proves: t3-normalize + t4-template + m3-string-builder + switch-dispatch lower tagged templates, loop string concatenation, and dense integer switch dispatch.
// @hir-forbid: TK_TAGGED_TEMPLATE
// @hir-require: HK_STR_JOIN
// @mir-require: intrinsic strbuf.new
// @mir-require: intrinsic strbuf.append
// @mir-require: 0: b2, 1: b3, 2: b4, 3: b5

function fmt(parts: TemplateStringsArray, code: number, label: string): string {
  return `${parts[0]}${code}:${label}${parts[2]}`;
}

export function buildReport(n: number, mode: 0 | 1 | 2 | 3): string {
  let tag = "none";
  switch (mode) {
    case 0: tag = "zero"; break;
    case 1: tag = "one"; break;
    case 2: tag = "two"; break;
    case 3: tag = "three"; break;
  }
  let out = fmt`[${mode}${tag}]`;
  for (let i = 0; i < n; i++) {
    out += "-" + tag;
  }
  return out;
}
```
