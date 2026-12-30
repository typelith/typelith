// CSS grid classes are native style fields (display grid, gridCols / gridRows, colSpan / rowSpan); the Web CSS is written from the same fields.
import assert from "node:assert/strict";
import { test } from "node:test";
import { StyleRegistry, webOf, DISPLAY, BIT4, FIELDS, UiClassConflictError } from "../dist/lapis-compiler/src/style.js";
import { webAtoms } from "../dist/lapis-compiler/src/css.js";
import { transform, createContext } from "../dist/lapis-compiler/src/transform.js";

test("grid, grid-cols-N, grid-rows-N, col-span-N, gap-*: native fields, no Web-only part", () => {
  const reg = new StyleRegistry();
  assert.deepEqual(reg.webOnly("grid grid-cols-4 grid-rows-2 gap-2 col-span-2 row-span-full p-2"), []);
  const one = (cls) => reg.token(cls, cls)[0].props;
  assert.equal(one("grid").display, DISPLAY.grid);
  assert.equal(webOf(one("grid")), undefined);
  const cols = one("grid-cols-4");
  assert.equal(cols.gridCols, 4);
  assert.ok(cols.mask4 & (1 << BIT4.gridCols));
  assert.equal(one("grid-cols-none").gridCols, 0);
  assert.ok(one("grid-cols-none").mask4 & (1 << BIT4.gridCols));
  assert.equal(one("grid-rows-3").gridRows, 3);
  assert.equal(one("grid-cols-16").gridCols, 16);
  assert.equal(one("col-span-2").colSpan, 2);
  assert.equal(one("col-span-full").colSpan, -1);
  assert.equal(one("row-span-3").rowSpan, 3);
  assert.equal(one("row-span-full").rowSpan, -1);
  for (const f of ["gridCols", "gridRows", "colSpan", "rowSpan"]) assert.ok(FIELDS.includes(f), f);
  assert.throws(() => reg.styleOf("grid-cols-65"), /unknown or unsupported Tailwind class 'grid-cols-65'/);
  assert.throws(() => reg.styleOf("col-span-0"), /unknown or unsupported/);
  assert.throws(() => reg.checkLiteral("grid flex"), UiClassConflictError);
  assert.doesNotThrow(() => reg.checkLiteral("grid grid-cols-4 gap-2 col-span-2"));
});

test("web: the same fields are written as real CSS grid declarations", () => {
  const ctx = createContext();
  ctx.add(transform({text: 'import {View} from "@lapisui/core";const v = <View class="grid grid-cols-4 grid-rows-none col-span-2 row-span-full"/>;', file: "a.tsx"}).collections);
  webAtoms(ctx);
  const css = ctx.cssModule();
  for (const decl of ["display:grid", "grid-template-columns:repeat(4, minmax(0, 1fr))", "grid-template-rows:none", "grid-column:span 2 / span 2", "grid-row:1 / -1"]) {
    assert.ok(css.includes(decl), decl + "\n" + css);
  }
});

test("placeholder: carries no record (the host applies it), and cannot be combined with other variants", () => {
  const reg = new StyleRegistry();
  assert.deepEqual(reg.token("placeholder:text-gray-400", "x"), []);
  assert.throws(() => reg.styleOf("hover:placeholder:text-gray-400"), /cannot be combined/);
  assert.throws(() => reg.styleOf("placeholder:no-such-class"), /unknown or unsupported/);
});
test("web: placeholder:<utility> is a rule of ::placeholder, apart from the same utility on the field", () => {
  const reg = new StyleRegistry();
  const { table, rules } = webAtoms({ reg, cands: new Set(["text-fg", "placeholder:text-muted-fg", "text-muted-fg"]) });
  const [key, name] = table["placeholder:text-muted-fg"];
  assert.deepEqual(rules.filter((r) => r.name === name).map((r) => r.rule), ["." + name + "::placeholder{color:var(--color-muted-fg, #52525bff)}"]);
  assert.notEqual(key, table["text-fg"][0]);
  assert.equal(table["text-muted-fg"][0], table["text-fg"][0]);
});
