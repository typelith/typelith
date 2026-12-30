import { compileRecipe, resolveRecipe, resolveRecipes } from "@lapisui/core/compiler-contracts";
import type { Recipe } from "@lapisui/core/compiler-contracts";
import type { Contribution } from "./context.js";
import type { StyleRegistry } from "./style.js";

export const recipeSpecifier = "@lapisui/kit/recipes.json";
const VERSION = 2;
/**
 * The package's recipes, `extends` resolved (S3): each entry is a whole recipe, so a consumer that extends one by name, and the
 * linker that registers the fragments, never see the chain. Names are unique.
 */
export function recipeManifest(recipes: readonly Recipe[], reg: StyleRegistry): string {
  const resolved = resolveRecipes(recipes);
  for (const recipe of resolved) for (const literal of compileRecipe(recipe).fragments) reg.checkLiteral(literal);
  return JSON.stringify({ version: VERSION, recipes: resolved });
}
/** The recipes of a manifest (undefined: none installed). */
export function manifestRecipes(source: string | undefined): Recipe[] {
  if (source === undefined) return [];
  const manifest = JSON.parse(source) as {version:number; recipes:Recipe[]};
  if (manifest.version !== VERSION || !Array.isArray(manifest.recipes)) throw new Error("invalid Lapis recipe manifest version");
  return manifest.recipes;
}
/** A recipe literal with its `extends` resolved against the installed manifest's recipes (`manifest` is read only when needed). */
export function resolveLiteral(input: Recipe, manifest: () => readonly Recipe[]): Recipe {
  if (input === null || typeof input !== "object" || input.extends === undefined) return input;
  const named = new Map<string, Recipe>();
  for (const recipe of manifest()) if (recipe.name !== undefined) named.set(recipe.name, recipe);
  return resolveRecipe(input, name => named.get(name));
}

/** Link fragments through the application's own class registry, including its theme and predicates. */
export function recipeContributions(source: string | undefined): Contribution[] {
  if (source === undefined) return [];
  const literals = new Set<string>();
  for (const recipe of manifestRecipes(source)) for (const literal of compileRecipe(recipe).fragments) literals.add(literal);
  const out: Contribution[] = [{kind:"use", feature:"dynClass"}];
  for (const literal of literals) {
    out.push({kind:"class",literal}, {kind:"candidates",words:literal.split(/\s+/)});
  }
  return out;
}
