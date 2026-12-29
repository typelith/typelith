import type { NodeSpec, SchemaSpec } from "@lapisui/editor"

/** Background and text color of a whole block, values are color numbers; a span's own color overrides them; they follow type conversion and splitting. */
const painted = {
  fill: { kind: "string", default: null, optional: true, carry: true },
  ink: { kind: "string", default: null, optional: true, carry: true },
} as const

// Node order also determines default content for empty containers.
export const blocks: readonly NodeSpec[] = [
  { name: "doc", content: "block+" },
  { name: "paragraph", group: "block", content: "inline*", attrs: painted },
  {
    name: "heading",
    group: "block",
    content: "inline*",
    defining: true,
    attrs: { level: { kind: "number", default: 1, values: [1, 2, 3, 4, 5, 6] }, ...painted },
  },
  { name: "blockquote", group: "block", content: "block+", defining: true, attrs: painted },
  {
    name: "callout",
    group: "block",
    content: "block+",
    defining: true,
    attrs: { kind: { kind: "string", default: "NOTE" } },
  },
  {
    name: "code_block",
    group: "block",
    content: "text*",
    marks: [],
    code: true,
    defining: true,
    attrs: { params: { kind: "string", default: "" } },
  },
  { name: "horizontal_rule", group: "block", atom: true },
]

export const mermaidNodes: readonly NodeSpec[] = [
  {
    name: "mermaid_block",
    group: "block",
    atom: true,
    attrs: {
      source: {
        kind: "string",
        default: "flowchart LR\n  A[输入] --> B[解析]\n  B --> C{渲染}\n  C -->|成功| D[呈现]\n  C -->|报错| E[提示]",
      },
    },
  },
]

export const latexNodes: readonly NodeSpec[] = [
  {
    name: "math_block",
    group: "block",
    atom: true,
    attrs: {
      source: {
        kind: "string",
        default: "\\int_{0}^{\\infty} e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}",
      },
    },
  },
]

export const contentNodes: readonly NodeSpec[] = [
  { name: "bullet_list", group: "block", content: "list_item+" },
  {
    name: "ordered_list",
    group: "block",
    content: "list_item+",
    // style is alpha or roman; without it numbers (nested levels alternate), an unknown one shows as numbers
    attrs: { order: { kind: "number", default: 1 }, style: { kind: "string", default: null, optional: true } },
  },
  { name: "task_list", group: "block", content: "task_item+" },
  { name: "list_item", content: "paragraph block*", defining: true, attrs: painted },
  {
    name: "task_item",
    content: "paragraph block*",
    defining: true,
    attrs: { checked: { kind: "boolean", default: false }, ...painted },
  },
  { name: "toggle_list", group: "block", content: "toggle_item+" },
  {
    name: "toggle_item",
    content: "paragraph block*",
    defining: true,
    attrs: { open: { kind: "boolean", default: true }, ...painted },
  },
  {
    name: "table",
    group: "block",
    content: "table_row+",
    isolating: true,
    attrs: { headRow: { kind: "boolean", default: null, optional: true }, headColumn: { kind: "boolean", default: null, optional: true } },
  },
  { name: "table_row", content: "table_cell+" },
  {
    name: "table_cell",
    content: "inline*",
    isolating: true,
    // fill is the number of the background color
    attrs: { width: { kind: "number", default: 0 }, head: { kind: "boolean", default: false }, fill: { kind: "string", default: null, optional: true } },
  },
  { name: "text", group: "inline" },
  { name: "hard_break", group: "inline", atom: true },
  {
    name: "image",
    group: "inline",
    atom: true,
    attrs: {
      src: { kind: "string" },
      alt: { kind: "string", default: null },
      title: { kind: "string", default: null },
      // 0 keeps the original size
      width: { kind: "number", default: 0 },
    },
  },
]

export const writerSpec: SchemaSpec = {
  nodes: [...blocks, ...mermaidNodes, ...latexNodes, ...contentNodes],
  marks: [
    {
      name: "link",
      inclusive: false,
      attrs: { href: { kind: "string" }, title: { kind: "string", default: null } },
    },
    { name: "em" },
    { name: "strong" },
    { name: "underline" },
    { name: "strike" },
    { name: "color", attrs: { value: { kind: "string" } } },
    { name: "highlight", attrs: { value: { kind: "string" } } },
    { name: "code", code: true },
    { name: "wiki", inclusive: false },
    { name: "tag", inclusive: false },
  ],
}
