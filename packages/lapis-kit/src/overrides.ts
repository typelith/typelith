// Design language S4: restyling @lapisui/kit by recipe name. The core applies override layers (variants(), S3); this module is the one
// place they come from: <UI.Overrides> in the ownership tree (portals included, since a context follows the owner scopes).
import { createContext, type Child, type ClassValue, type RecipeOverride } from '@lapisui/core';
import { lazyChild, sessionService } from '@lapisui/core/bridge';
import { defer } from '@lapisui/core/signals';
import { buttonVariants, dialogVariants, parts, partsVariants } from './recipes.js';

type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'destructive';
type ButtonSize = 'sm' | 'md' | 'lg' | 'icon';
export interface ButtonOverride {
  base?: ClassValue;
  slots?: { root?: ClassValue };
  variants?: {
    variant?: { primary?: ClassValue; secondary?: ClassValue; outline?: ClassValue; ghost?: ClassValue; destructive?: ClassValue };
    size?: { sm?: ClassValue; md?: ClassValue; lg?: ClassValue; icon?: ClassValue };
  };
  compoundVariants?: readonly { when: { variant?: ButtonVariant; size?: ButtonSize }; class: ClassValue }[];
}
export interface InputOverride {
  base?: ClassValue;
  slots?: { root?: ClassValue };
  variants?: { multiline?: { true?: ClassValue; false?: ClassValue } };
}
interface SwitchSlots { root?: ClassValue; thumb?: ClassValue }
export interface SwitchOverride { base?: ClassValue; slots?: SwitchSlots }
interface CheckboxSlots { root?: ClassValue; indicator?: ClassValue }
export interface CheckboxOverride { base?: ClassValue; slots?: CheckboxSlots }
interface SliderSlots { root?: ClassValue; track?: ClassValue; range?: ClassValue; thumb?: ClassValue }
export interface SliderOverride { base?: ClassValue; slots?: SliderSlots }
interface DialogSlots {
  overlay?: ClassValue; content?: ClassValue; title?: ClassValue; description?: ClassValue; actions?: ClassValue; ok?: ClassValue; cancel?: ClassValue;
}
export interface DialogOverride { base?: ClassValue; slots?: DialogSlots }
type ToastPlacement = 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right';
interface ToastSlots { root?: ClassValue; toast?: ClassValue; title?: ClassValue; description?: ClassValue; action?: ClassValue; close?: ClassValue }
export interface ToastOverride {
  base?: ClassValue;
  slots?: ToastSlots;
  variants?: { position?: { [P in ToastPlacement]?: ClassValue | ToastSlots } };
  compoundVariants?: readonly { when: { position?: ToastPlacement }; class: ClassValue | ToastSlots }[];
}
/** The shared parts recipe (one slot per part) until the per-part recipes of the recipe rewrite (S5) replace it. */
export interface PartsOverride { slots?: { readonly [part: string]: ClassValue } }
/** Overrides by recipe name. The class values are `cls(…)` constants, so the build validates them and links them into the class table. */
export interface UIOverrides {
  Button?: ButtonOverride;
  Input?: InputOverride;
  Switch?: SwitchOverride;
  Checkbox?: CheckboxOverride;
  Slider?: SliderOverride;
  Dialog?: DialogOverride;
  Toast?: ToastOverride;
  Parts?: PartsOverride;
}
/** Typed identity: checks a map against the components' override interfaces. */
export function defineOverrides(map: UIOverrides): UIOverrides { return map; }

const OverridesContext = createContext<readonly UIOverrides[]>([]);
/** The outermost providers of a window: what confirm() / alert() read when called from an event handler (no render scope). */
interface WindowOverrides { roots: (() => readonly UIOverrides[])[] }
const windowOverrides = (): WindowOverrides => sessionService('@lapisui/kit/overrides', () => ({ roots: [] }));

export interface OverridesProps { value: UIOverrides; children: Child }
/** Applies `value` over the overrides of the enclosing providers (outermost first) to every @lapisui/kit component below, in place. */
function Overrides(p: OverridesProps): Child {
  // at mount, where the enclosing providers are (an eagerly built child is not mounted yet)
  return lazyChild(() => {
    const outer = OverridesContext.reader();
    const read = (): readonly UIOverrides[] => outer === undefined ? [p.value] : [...outer(), p.value];
    if (outer === undefined) {
      const roots = windowOverrides().roots;
      roots.push(read);
      defer(() => { const at = roots.indexOf(read); if (at >= 0) roots.splice(at, 1); });
    }
    return OverridesContext.Provider({ get value() { return read(); }, get children() { return p.children; } });
  });
}
export const UI = { Overrides };

function layersOf(list: readonly UIOverrides[], name: keyof UIOverrides): readonly RecipeOverride[] | undefined {
  let out: RecipeOverride[] | undefined;
  for (const map of list) {
    const layer = map[name];
    if (layer !== undefined) (out ??= []).push(layer);
  }
  return out;
}
/** The override layers of a recipe where the caller renders (read in a class getter, so a new value restyles in place). */
export function overridesOf(name: keyof UIOverrides): readonly RecipeOverride[] | undefined {
  return layersOf(OverridesContext.value, name);
}
/**
 * The same for an imperative dialog: the render scope's providers when called in one, otherwise the window's outermost provider
 * (an event handler has no scope, so it would read the defaults). Returned as a reader: the dialog's class getters call it.
 */
export function windowOverridesOf(name: keyof UIOverrides): () => readonly RecipeOverride[] | undefined {
  const read = OverridesContext.reader() ?? windowOverrides().roots[0];
  return () => read === undefined ? undefined : layersOf(read(), name);
}

// ---- Module-level recipe results become reads: the precomputed value while nothing overrides the recipe ----
type Part = keyof typeof parts;
/** A part of the shared parts recipe with the overrides where it renders. */
export function part(name: Part): ClassValue {
  const layers = overridesOf('Parts');
  return layers === undefined ? parts[name] : partsVariants(undefined, layers)[name];
}
const plainButtons = { primary: buttonVariants(), secondary: buttonVariants({ variant: 'secondary' }) };
/** The default-size primary / secondary Button classes the overlay parts use. */
export function buttonClass(variant: 'primary' | 'secondary'): ClassValue {
  const layers = overridesOf('Button');
  return layers === undefined ? plainButtons[variant] : buttonVariants({ variant }, layers);
}
const plainDialog = dialogVariants();
export type DialogSlotClasses = ReturnType<typeof dialogVariants>;
export function dialogSlots(): DialogSlotClasses {
  const layers = overridesOf('Dialog');
  return layers === undefined ? plainDialog : dialogVariants(undefined, layers);
}
