import { cls, Image, Text } from "@lapisui/core"
import type { Node } from "../api/index.ts"
import type { ClassValue, Child } from "@lapisui/core"
type LapisSpec = { class?: ClassValue; component?: () => Child }

export function basicNode(node: Node): LapisSpec {
  switch (node.type) {
    case "heading":
      return { class: node.attrs.level === 1 ? cls("text-3xl font-bold") : cls("text-xl font-bold") }
    case "blockquote":
      return { class: cls("border-l-2 pl-4") }
    case "code_block":
      return { class: cls("font-mono whitespace-pre") }
    case "horizontal_rule":
      return { class: cls("border-t") }
    case "image": {
      const { src, alt } = node.attrs
      if (typeof src !== "string") throw new RangeError("Expected an image URL")
      return { component: () => Image({ src, alt: typeof alt === "string" ? alt : "" }) }
    }
    case "hard_break":
      return { component: () => Text({ children: "\n" }) }
    default:
      return {}
  }
}

export function basicMark(name: string): LapisSpec {
  switch (name) {
    case "strong":
      return { class: cls("font-bold") }
    case "em":
      return { class: cls("italic") }
    case "link":
      return { class: cls("underline") }
    case "code":
      return { class: cls("font-mono") }
    default:
      return {}
  }
}
