import type { ThemeColors, ThemeSpacing, ThemeRadius, ThemeFontSize, ThemeShadow, ThemeScreens, ThemeContainers } from './default-theme.js';
import { Scope, scope, effect, batch } from '../signals/index.js';
import { lazyMemo } from '../signals/core.js';
import { RenderView, Place, mount, mountedHosts, onRootMount } from '../runtime/runtime.js';
import type { Child } from '../types.js';
import { currentRoot, findRoot, onSystemColorScheme } from '../window/window.js';
import type { RenderRoot, ThemeData, WindowState } from '../window/window.js';
import { defaultTheme } from './default-theme.js';
export type ColorSchemeSetting = 'light' | 'dark' | 'system';
/** Token overrides for a subtree. The color scheme is not one of them: it is app-wide, set only by Theme.setColorScheme at the root. */
export interface ThemeOverride { colors?: Partial<Record<keyof ThemeColors, string | {light:string;dark:string}>>; spacing?: Partial<ThemeSpacing>; radius?: Partial<ThemeRadius>; fontSize?: Partial<ThemeFontSize>; shadow?: Partial<ThemeShadow> }
export interface ResolvedTheme { colorScheme:'light'|'dark'; colors:Readonly<ThemeColors>; spacing:Readonly<ThemeSpacing>; radius:Readonly<ThemeRadius>; fontSize:Readonly<ThemeFontSize>; shadow:Readonly<ThemeShadow>; screens:Readonly<ThemeScreens>; containers:Readonly<ThemeContainers> }
// The lexical palette survives scheme changes, detached layers and parked subtrees.
const providers = new WeakMap<Scope, () => ThemeData>();
/** The app-wide color scheme setting; one per isolate. */
let setting: ColorSchemeSetting = 'system';
function resolve(data: ThemeData, colorScheme:'light'|'dark'): ResolvedTheme {
  const pick = (v: string | { light: string; dark: string } | undefined, fallback: string): string =>
    v === undefined ? fallback : typeof v === 'string' ? v : v[colorScheme];
  const colors = {} as ThemeColors;
  for (const name of Object.keys(data.colors)) colors[name as keyof ThemeColors] = pick(data.colors[name], '');
  // merge(defaultTheme, ...) already supplies every generated token.
  return { ...data, colorScheme, colors } as ResolvedTheme;
}
/** The system scheme of a window, read without tracking. */
function system(env: RenderRoot): 'light' | 'dark' { return env.window.data.peek().colorScheme; }
// Keep defaults out of the host palette. A present key is explicit even if
// its value equals a default. Dropping it exposes the next lexical layer.
function overlay<T>(base: Readonly<Record<string,T>> | undefined, patch: Readonly<Record<string,T | undefined>> | undefined): Record<string,T> {
  const result = { ...base };
  if (patch) for (const key of Object.keys(patch)) {
    const value = patch[key];
    if (value !== undefined) result[key] = value;
  }
  return result;
}
function merge(base: ThemeData | undefined, patch: Partial<ThemeData>): ThemeData {
  const colors = overlay(base?.colors, patch.colors);
  for (const name of Object.keys(colors)) {
    const value = colors[name];
    if (typeof value === 'object') colors[name] = { light: value.light, dark: value.dark };
  }
  return {
    colors,
    spacing: overlay(base?.spacing, patch.spacing),
    radius: overlay(base?.radius, patch.radius),
    fontSize: overlay(base?.fontSize, patch.fontSize),
    shadow: overlay(base?.shadow, patch.shadow),
    screens: overlay(base?.screens, patch.screens),
    containers: overlay(base?.containers, patch.containers),
  };
}
const empty = merge(undefined, {});
const rootData = new WeakMap<RenderRoot, ThemeData>();
function nearest(): (() => ThemeData) | undefined {
  for (let owner = Scope.current(); owner; owner = owner.parent) {
    const found = providers.get(owner);
    if (found) return found;
  }
  return undefined;
}
export function lexicalTheme(): ThemeData {
  const provider = nearest();
  if (provider) return provider();
  const env = currentRoot();
  let data = rootData.get(env);
  if (!data) {
    data = env.options.theme ? merge(undefined, env.options.theme) : empty;
    rootData.set(env, data);
  }
  return data;
}
export function bindTheme<N>(host: import('../host/protocol/contract.js').MountHost<N>, node: N, read: () => ThemeData = lexicalTheme): void {
  effect(() => host.setTheme?.(node, read(), currentRoot().window.effectiveScheme.value));
}
const SCHEME_MESSAGE = "Theme.Provider: colorScheme is app-wide; call Theme.setColorScheme('light' | 'dark' | 'system') at the app root";
class ThemeView extends RenderView {
  constructor(readonly props: { value: ThemeOverride; children: Child }) { super(); }
  override mount<N>(place: Place<N>): void {
    const parent = nearest(), root = parent ? undefined : lexicalTheme();
    const owner = scope();
    owner.run(() => {
      // Keep the provider on the child scope so a rerunning value getter sees the parent palette.
      const local = lazyMemo(() => {
        const value = this.props.value;
        if ('colorScheme' in value) throw new Error(SCHEME_MESSAGE);
        return merge(root, value);
      });
      const palette = parent ? lazyMemo(() => merge(parent(), local())) : local;
      const content = scope();
      providers.set(content, palette);
      content.run(() => {
        const wrapper = place.host.themeContainer?.(place.parent, place.before);
        if (wrapper !== undefined) {
          place.renderer.own(wrapper);
          bindTheme(place.host, wrapper, local);
        }
        mount(this.props.children, wrapper === undefined ? place : new Place(place.renderer, wrapper, null));
      });
    });
  }
}
function applyScheme(host: import('../host/protocol/contract.js').MountHost<unknown>): void {
  const env = host.context;
  if (!env) return;
  const resolved = setting === 'system' ? system(env) : setting;
  host.setColorScheme?.(setting, resolved);
  env.window.effectiveScheme.value = resolved;
}
onSystemColorScheme((window: WindowState) => {
  if (setting === 'system') for (const host of mountedHosts()) if (host.context?.window === window) applyScheme(host);
});
export class Theme {
  private constructor() {}
  static Provider(props: { value: ThemeOverride; children: Child }): Child { return new ThemeView(props); }
  /** Tracks lexical overrides and the effective window scheme. */
  static get value(): ResolvedTheme { return resolve(merge(defaultTheme, lexicalTheme()), currentRoot().window.effectiveScheme.value); }
  /** The color scheme in effect here ('light' | 'dark'); outside a render root the app-wide setting (system → 'light'). */
  static get colorScheme(): 'light' | 'dark' {
    if (Scope.current() === undefined && findRoot() === undefined) return setting === 'dark' ? 'dark' : 'light';
    return currentRoot().window.effectiveScheme.value;
  }
  /** The app-wide setting last passed to `setColorScheme` ('system' by default). */
  static get colorSchemeSetting(): ColorSchemeSetting { return setting; }
  /** Switch the app-wide color scheme; publish one update to each live surface. */
  static setColorScheme(scheme: ColorSchemeSetting): void {
    if (scheme !== 'light' && scheme !== 'dark' && scheme !== 'system') throw new RangeError('Theme.setColorScheme expects light, dark or system');
    if (scheme === setting) return;
    setting = scheme;
    batch(() => { for (const host of mountedHosts()) applyScheme(host); });
  }
  static color(token: keyof ThemeColors): string { return this.value.colors[token]; }
  static spacing(token: keyof ThemeSpacing): number { return this.value.spacing[token]; }
  static radius(token: keyof ThemeRadius): number { return this.value.radius[token]; }
  static fontSize(token: keyof ThemeFontSize): number { return this.value.fontSize[token]; }
  /** Tracked, and changes only where the window's width crosses the breakpoint. */
  static screen(name: keyof ThemeScreens): boolean { return currentRoot().atLeast(this.value.screens[name]); }
}
// A setting made before a root mounts still reaches its host.
onRootMount(applyScheme);
