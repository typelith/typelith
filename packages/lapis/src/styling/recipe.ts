/** Recipe v1. Fragment ids are local to a recipe, in declaration order. */
export type Fragment = string | Record<string, string>;
type Selection = Record<string,string|boolean>;
export interface Recipe {
  /** Design language S3: the globally unique name overrides address ("Button", "Menu.Item"). */
  name?: string;
  /** A named recipe this one inherits; the build resolves it statically (resolveRecipe), compileRecipe never sees it. */
  extends?: string;
  base?: string;
  slots?: Record<string,string>;
  variants?: Record<string, Record<string, Fragment>>;
  defaultVariants?: Selection;
  compoundVariants?: readonly { when: Selection; class: Fragment }[];
}
interface Piece { slot: string; id: number }
export interface CompiledRecipe {
  name?: string;
  fragments: string[];
  slots: string[];
  primary: string;
  initial: Piece[];
  axes: Record<string,Record<string,Piece[]>>;
  defaults: Selection;
  compounds: { when: Selection; pieces: Piece[] }[];
}

function dictionary(value:unknown, where:string):void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('variants: expected object at '+where);
}
export function compileRecipe(input: Recipe): CompiledRecipe {
  dictionary(input,'recipe');
  for (const key of Object.keys(input)) {
    if (key==='extends') throw new Error('variants: extends '+String(input.extends)+' is resolved by the build, not at run time');
    if (!['name','base','slots','variants','defaultVariants','compoundVariants'].includes(key)) throw new Error('variants: unknown key '+key);
  }
  if (input.name!==undefined && (typeof input.name!=='string' || input.name==='')) throw new Error('variants: name must be a non-empty string');
  const slots = input.slots ?? {root:''};
  dictionary(slots,'slots');
  const names = Object.keys(slots);
  if (!names.length) throw new Error('variants: empty slots');
  const primary = names.includes('root') ? 'root' : names[0]!;
  const fragments:string[] = [];
  const ids = new Map<string,number>();
  function piece(slot:string, text:string): Piece {
    if (!names.includes(slot) || slot==='__proto__') throw new Error('variants: unknown slot '+slot);
    if (typeof text !== 'string') throw new Error('variants: expected class literal for '+slot);
    let id = ids.get(text);
    if (id===undefined) { id=fragments.length; ids.set(text,id); fragments.push(text); }
    return {slot,id};
  }
  function parts(value:Fragment): Piece[] {
    if (typeof value==='string') return [piece(primary,value)];
    dictionary(value,'fragment');
    return Object.keys(value).map(slot=>piece(slot,value[slot]!));
  }
  const initial:Piece[] = [];
  if (input.base!==undefined) for (const slot of names) initial.push(piece(slot,input.base));
  if (input.slots) initial.push(...parts(input.slots));
  const axes:Record<string,Record<string,Piece[]>> = {};
  const variants = input.variants ?? {};
  dictionary(variants,'variants');
  for (const name of Object.keys(variants)) {
    if (['__proto__','class','classes'].includes(name)) throw new Error('variants: reserved axis '+name);
    const choices=variants[name]!;
    dictionary(choices,name);
    const compiled:Record<string,Piece[]> = {};
    for (const key of Object.keys(choices)) {
      if (key==='__proto__') throw new Error('variants: invalid choice');
      compiled[key]=parts(choices[key]!);
    }
    axes[name]=compiled;
  }
  function check(values:Selection):void {
    dictionary(values,'selection');
    for (const key of Object.keys(values)) {
      const choice=values[key]!;
      if (!Object.hasOwn(axes,key) || (typeof choice!=='string' && typeof choice!=='boolean') || !Object.hasOwn(axes[key]!,String(choice)))
        throw new Error('variants: invalid choice for '+key);
    }
  }
  const defaults=input.defaultVariants ?? {};
  check(defaults);
  const compounds = input.compoundVariants ?? [];
  if (!Array.isArray(compounds)) throw new Error('variants: compoundVariants must be an array');
  const compiled:CompiledRecipe = {slots:names,primary,fragments,initial,axes,defaults,compounds:compounds.map(c=>{
    check(c.when);
    return {when:c.when,pieces:parts(c.class)};
  })};
  if (input.name!==undefined) compiled.name=input.name;
  return compiled;
}

/**
 * `extends`: the recipe with its ancestors merged in, parent first; the child's keys win (base; a slot by name; a variant choice
 * by axis and choice; a default by axis), compound variants are the parent's followed by the child's. `lookup` names the recipes in
 * scope (the package manifest); a missing or cyclic ancestor is a build error.
 */
export function resolveRecipe(input: Recipe, lookup: (name: string) => Recipe | undefined): Recipe {
  const chain: string[] = input.name===undefined ? [] : [input.name];
  let out: Recipe = withoutExtends(input);
  let parent = input.extends;
  while (parent!==undefined) {
    if (typeof parent!=='string') throw new Error('variants: extends must name a recipe');
    if (chain.includes(parent)) throw new Error('variants: cyclic extends '+[...chain,parent].join(' -> '));
    const next = lookup(parent);
    if (next===undefined) throw new Error('variants: extends unknown recipe '+parent);
    chain.push(parent);
    out = merge(next, out);
    parent = next.extends;
  }
  return out;
}
/** The manifest's recipes, each resolved against the others; names are unique. */
export function resolveRecipes(list: readonly Recipe[]): Recipe[] {
  const named = new Map<string,Recipe>();
  for (const recipe of list) {
    dictionary(recipe,'recipe');
    if (recipe.name===undefined) continue;
    if (named.has(recipe.name)) throw new Error('variants: duplicate recipe name '+recipe.name);
    named.set(recipe.name,recipe);
  }
  return list.map(recipe=>recipe.extends===undefined ? recipe : resolveRecipe(recipe,name=>named.get(name)));
}
function withoutExtends(input: Recipe): Recipe {
  const out: Recipe = {};
  if (input.name!==undefined) out.name=input.name;
  if (input.base!==undefined) out.base=input.base;
  if (input.slots!==undefined) out.slots=input.slots;
  if (input.variants!==undefined) out.variants=input.variants;
  if (input.defaultVariants!==undefined) out.defaultVariants=input.defaultVariants;
  if (input.compoundVariants!==undefined) out.compoundVariants=input.compoundVariants;
  return out;
}
function merge(parent: Recipe, child: Recipe): Recipe {
  const out: Recipe = {};
  if (child.name!==undefined) out.name=child.name;
  const base = child.base ?? parent.base;
  if (base!==undefined) out.base=base;
  if (parent.slots!==undefined || child.slots!==undefined) out.slots={...parent.slots,...child.slots};
  if (parent.variants!==undefined || child.variants!==undefined) {
    const variants: Record<string,Record<string,Fragment>> = {};
    for (const axis of Object.keys(parent.variants ?? {})) variants[axis]={...parent.variants![axis]};
    for (const axis of Object.keys(child.variants ?? {})) {
      const choices=child.variants![axis]!, merged=variants[axis] ?? {};
      for (const key of Object.keys(choices)) {
        const a=merged[key], b=choices[key]!;
        merged[key]=typeof a==='object' && typeof b==='object' ? {...a,...b} : b;
      }
      variants[axis]=merged;
    }
    out.variants=variants;
  }
  if (parent.defaultVariants!==undefined || child.defaultVariants!==undefined) out.defaultVariants={...parent.defaultVariants,...child.defaultVariants};
  if (parent.compoundVariants!==undefined || child.compoundVariants!==undefined)
    out.compoundVariants=[...(parent.compoundVariants ?? []),...(child.compoundVariants ?? [])];
  return out;
}
