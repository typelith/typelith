import { INTRINSICS, sigText } from "../../packages/compiler/src/hir/intrinsics/registry-defs.ts";
import * as abi from "../../packages/compiler/src/emit/ir/m5-abi.gen.ts";
import { loadAbiManifest, type AbiManifestV1 } from "../../packages/compiler/src/emit/runtime/rt-signature.ts";

// The checkout and the archive consume identical build.rs output. No Rust
// declarations or TypeScript signatures are parsed here.
function managedBindingsDeclaration(manifest: AbiManifestV1): string {
  const { byManaged } = loadAbiManifest(manifest);
  const lines = [
    "// Generated from AbiManifestV1 by tools/codegen/gen-rt-bindings.ts.",
    "// L2a contract: implicit current isolate/heap; birth=0; checked status/out.",
    'declare module "lith:internal:runtime" {',
    "  export interface Table { readonly __rtTable: unique symbol }",
    "  export interface TableCursor { readonly __rtTableCursor: unique symbol }",
    "  export interface Bytes { readonly __rtBytes: unique symbol }",
    "  export interface TimerToken { readonly __rtTimer: unique symbol }",
    "  export interface PortToken { readonly __rtPort: unique symbol }",
    "  export interface IsolateReference { readonly __rtReference: unique symbol }",
    "  export interface Detached { readonly __rtDetached: unique symbol }",
    "  export type Function = (...args: never[]) => unknown;",
  ];
  for (const [name, entry] of byManaged) {
    const args = entry.params.filter(a => a.role === "arg").map(a => `${a.name}: ${a.managedType}`);
    const result = entry.params.find(a => a.role === "out") ?? entry.ret;
    lines.push(`  export function ${name}(${args.join(", ")}): ${result.managedType};`);
  }
  lines.push("}", "");
  return lines.join("\n");
}

function coreDeclaration(): string {
  const lines = [
    "// Generated from registry-defs.ts and AbiSpec.lean by tools/codegen/gen-rt-bindings.ts.",
    'declare module "lith:internal:core" {',
    '  import type { Bytes } from "lith:internal:runtime";',
    "  enum Constants {",
  ];
  for (const [name, value] of Object.entries(abi)) {
    if (typeof value === "number" && /^(STD_BRAND_|TABLE_KIND_|OWN_|ATOMIC_|PORT_|STATUS_|(MESSAGE|MESSAGE_ERROR|IDLE)_PORT$)/.test(name)) {
      lines.push("    " + name.replace(/^STD_BRAND_/, "BRAND_") + " = " + value + ",");
    }
  }
  lines.push("  }", "  export { Constants as const };");
  const groups = new Map<string, string[]>();
  for (const row of INTRINSICS) {
    const [ns, method] = row.name.split(".");
    if (!ns || !method) throw new Error("expected namespaced primitive " + row.name);
    const members = groups.get(ns) ?? [];
    for (const comment of row.doc) members.push("    // " + comment);
    members.push("    " + method + sigText(row.sig) + ";");
    groups.set(ns, members);
  }
  for (const [name, members] of groups) lines.push("", "  export const " + name + ": {", ...members, "  };");
  lines.push(
    "",
    "  // On a std class: the fields it declares are internal. On a member of one: that member is. No program finds an internal member by its name.",
    "  export function internal(value: unknown, context: DecoratorContext): void;",
    "  // On a field of a std class: an own property that Object.keys, JSON and spread leave out. On the class: all fields that its instances have from it.",
    "  export function nonEnumerable(value: unknown, context: DecoratorContext): void;",
  );
  lines.push("}", "");
  return lines.join("\n");
}
export function runtimeBindingFiles(manifest: AbiManifestV1): Map<string, string> {
  return new Map([
    ["packages/std/primitives.d.ts", coreDeclaration()],
    ["packages/std/internal-runtime.d.ts", managedBindingsDeclaration(manifest)],
  ]);
}
