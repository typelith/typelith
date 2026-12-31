import { atCaller, variants as variantsMacro } from '#macros';
import type { ClassValue } from './class.js';
import { compileRecipe } from './recipe.js';
import type { Recipe, Fragment, CompiledRecipe } from './recipe.js';

type Axes = Record<string,Record<string,Fragment>>;
type Flags = { true:true; false:false };
type Choices<A extends Axes> = { [K in keyof A]?: (keyof A[K] & string) | Flags[keyof A[K] & keyof Flags] };
type Config<A extends Axes> = {
  name?:string; extends?:string; base?:string; variants?:A; defaultVariants?:Choices<A>;
  compoundVariants?:readonly {when:Choices<A>;class:Fragment}[];
};
type Overrides = {class?:ClassValue};
/** A fragment of an override: classes of the primary slot, or classes by slot. The classes are validated ones (`cls(…)`). */
export type OverrideFragment = ClassValue | object;
/**
 * Design language S3: one layer of restyling over a recipe, the recipe's own shape with class values. The core only applies layers;
 * where they come from is the caller's (@lapisui/kit reads them from its `UI.Overrides`). `slots` / `variants` are by name: an axis,
 * choice or slot the recipe does not have is an error in a dev build and ignored in a release build.
 */
export interface RecipeOverride {
  base?: ClassValue;
  slots?: object;
  variants?: object;
  compoundVariants?: readonly { when: object; class: OverrideFragment }[];
}
/** Override layers, outermost first: each is applied after the recipe's compounds and before the caller's `classes` / `class`. */
export type RecipeOverrides = readonly RecipeOverride[];
export function variants<const A extends Axes, const S extends Record<string,string>>(
  config:Config<A> & {slots:S}
): (props?:Choices<A> & Overrides & {classes?:Partial<Record<keyof S,ClassValue>>}, override?:RecipeOverrides)=>Readonly<Record<keyof S,ClassValue>>;
export function variants<const A extends Axes>(
  config:Config<A> & {slots?:never}
): (props?:Choices<A> & Overrides, override?:RecipeOverrides)=>ClassValue;
export function variants(input:object): (props?:object, override?:RecipeOverrides)=>ClassValue | Record<string,ClassValue> {
  if (atCaller) return variantsMacro(input) as () => ClassValue;
  const config=input as Recipe;
  return compose(compileRecipe(config),config.slots!==undefined,true);
}
/** Native macro entry. The build has already validated and indexed the fragments; `strict` is false in a release build.
 */
export function recipeFromJSON<T>(encoded:string):T {
  const plan=JSON.parse(encoded) as {recipe:CompiledRecipe; multi:boolean; strict?:boolean};
  return compose(plan.recipe,plan.multi,plan.strict!==false) as unknown as T;
}
type Slots = Record<string,ClassValue[]>;
function compose(recipe:CompiledRecipe,multi:boolean,strict:boolean):(props?:object, override?:RecipeOverrides)=>ClassValue | Record<string,ClassValue> {
  return (props:object={}, override?:RecipeOverrides)=>{
    const options=props as Record<string,string|boolean>;
    const overrides=props as {class?:ClassValue;classes?:Record<string,ClassValue>};
    const result:Slots={};
    for (const slot of recipe.slots) result[slot]=[];
    const add=(pieces:readonly {slot:string;id:number}[]):void=>{
      for (const p of pieces) result[p.slot]!.push(recipe.fragments[p.id]);
    };
    add(recipe.initial);
    const selected:Record<string,string|boolean>={};
    for (const axis of Object.keys(recipe.axes)) {
      const key=options[axis] ?? recipe.defaults[axis];
      if (key===undefined) continue;
      const choices=recipe.axes[axis]!;
      if (!Object.hasOwn(choices,String(key))) throw new Error('variants: invalid choice for '+axis);
      selected[axis]=key;
      add(choices[String(key)]!);
    }
    for (const rule of recipe.compounds) {
      if (Object.keys(rule.when).every(k=>selected[k]===rule.when[k])) add(rule.pieces);
    }
    if (override!==undefined) for (const layer of override) applyOverride(recipe,layer,selected,result,strict);
    for (const slot of recipe.slots) result[slot]!.push(overrides.classes?.[slot]);
    result[recipe.primary]!.push(overrides.class);
    return multi ? result : result[recipe.primary]!;
  };
}
/** One layer, in the recipe's own phase order: base / slots, then the selected variants, then the matching compounds. */
function applyOverride(recipe:CompiledRecipe,layer:RecipeOverride,selected:Record<string,string|boolean>,result:Slots,strict:boolean):void {
  const unknown=(what:string):void=>{
    if (strict) throw new Error('variants: override of '+(recipe.name ?? 'a recipe')+' names unknown '+what);
  };
  const put=(slot:string,value:ClassValue):void=>{
    const list=Object.hasOwn(result,slot) ? result[slot] : undefined;
    if (list===undefined) unknown('slot '+slot); else list.push(value);
  };
  const spread=(fragment:OverrideFragment):void=>{
    if (fragment!==null && typeof fragment==='object' && !Array.isArray(fragment)) {
      const bySlot=fragment as Record<string,ClassValue>;
      for (const slot of Object.keys(bySlot)) put(slot,bySlot[slot]);
    } else put(recipe.primary,fragment as ClassValue);
  };
  if (layer.base!==undefined) for (const slot of recipe.slots) result[slot]!.push(layer.base);
  if (layer.slots!==undefined) {
    const slots=layer.slots as Record<string,ClassValue>;
    for (const slot of Object.keys(slots)) put(slot,slots[slot]);
  }
  if (layer.variants!==undefined) {
    const axes=layer.variants as Record<string,Record<string,OverrideFragment>>;
    for (const axis of Object.keys(axes)) {
      const choices=axes[axis];
      if (choices===undefined) continue;
      const own=Object.hasOwn(recipe.axes,axis) ? recipe.axes[axis] : undefined;
      if (own===undefined) { unknown('variant '+axis); continue; }
      for (const choice of Object.keys(choices)) if (!Object.hasOwn(own,choice)) unknown('choice '+axis+'='+choice);
    }
    for (const axis of Object.keys(recipe.axes)) {
      const key=selected[axis];
      const choices=Object.hasOwn(axes,axis) ? axes[axis] : undefined;
      if (key===undefined || choices===undefined) continue;
      if (Object.hasOwn(choices,String(key))) spread(choices[String(key)]!);
    }
  }
  if (layer.compoundVariants!==undefined) for (const rule of layer.compoundVariants) {
    const when=rule.when as Record<string,string|boolean>;
    let hit=true;
    for (const axis of Object.keys(when)) {
      const own=Object.hasOwn(recipe.axes,axis) ? recipe.axes[axis] : undefined;
      if (own===undefined || !Object.hasOwn(own,String(when[axis]))) { unknown('compound condition '+axis+'='+String(when[axis])); hit=false; }
      else if (selected[axis]!==when[axis]) hit=false;
    }
    if (hit) spread(rule.class);
  }
}
