import type { Element } from './dom/dom-types.js';
import { signal } from './signals/index.js';
import type { Signal } from './signals/index.js';
export type { PresencePhase } from './runtime/control.js';
export { Presence, Show, For, Switch, Match, Else, ErrorBoundary } from './runtime/control.js';
export { Portal, portal } from './runtime/portal.js';
export type { PortalProps, PortalOptions, PortalHandle } from './runtime/portal.js';
export { NavigationStack, NavigationEntries, Single, Sheet, ListDetail } from './window/navigation.js';
export type { NavigationStackProps, Scene, SceneProps, EntriesOptions, EntryCodec } from './window/navigation.js';
export { createContext, Context } from './runtime/context.js';
export type { Component, Child, Ref, ViewProps, TextProps, ImageProps, IconProps, InputProps, TextAreaProps, TextFieldProps, ScrollProps, LinkProps, AriaRole, AriaAttributeName } from './types.js';
export type { HapticKind, NativeMenuItem } from './host/native/native-menu.js';
export { haptic, setMenuBar, supportsHaptic, supportsMenuBar } from './host/window/feedback.js';
export type { App } from './runtime/runtime.js';
// Resource handles
export type { ImageSource, ImageLoader } from './graphics/assets.js';
export type { BackEvent, BackLayer } from './host/window/back.js';
export { refresh, onMount } from './runtime/runtime.js';
export { setLanguage } from './runtime/language.js';
export type RenderTarget = Element;
export function ref<T extends Element>():Signal<T|undefined> { return signal<T|undefined>(undefined); }
// There is no built-in Button or Break (the headless Button is in @lapisui/primitives; a line break is "\n" in a pre-line paragraph)
export { View, Text, Image, Icon, Input, TextArea, Scroll, Link } from './dom/elements.js';
// vector paths
export { Path, path, PathBuilder, Gradient } from './graphics/path.js';
export type { PathProps, PathNumber, TransformObject } from './graphics/path.js';
// gradient values (the <Svg> shapes are in '@lapisui/core/svg')
export { linearGradient, radialGradient } from './svg.js';
export type { LinearGradientSpec, RadialGradientSpec, GradientStop } from './svg.js';
export type { PathElement } from './dom/dom-types.js';
export { exit, attachments } from './runtime/attachments.js';
// Attachments: accessibility, recognised presses, context menus, focus within a subtree, keyboard avoidance
export { a11y } from './a11y/attach.js';
export type { A11yOptions } from './a11y/attach.js';
export { contextMenu } from './interaction/context-menu.js';
export type { ContextMenuOptions, ContextPoint, ContextSource } from './interaction/context-menu.js';
export { focusWithin } from './interaction/focus-within.js';
export type { FocusWithinOptions } from './interaction/focus-within.js';
export { avoidKeyboard } from './interaction/avoid-keyboard.js';
export type { Attachment, ExitOptions } from './runtime/attachments.js';
export { drag, swipe, pinch, press } from './interaction/gestures.js';
export { back } from './interaction/back.js';
export type { BackOptions } from './interaction/back.js';
export type { PressOptions, DragState, PinchState, DragOptions, SwipeOptions, PinchOptions } from './interaction/gestures.js';

export { Await, Suspense } from './runtime/async.js';
export type { AwaitProps } from './runtime/async.js';

export { Window } from './window/window-class.js';
export { PlatformError } from './window/window.js';
export type { WindowData, WindowStateKind, TitleBarArea, CloseRequest, PlatformErrorCode, UserAction, RenderOptions, ThemeData, SafeArea, KeyboardState, PointerInfo } from './window/window.js';
export { Theme } from './styling/theme.js';
export type { ThemeOverride, ResolvedTheme } from './styling/theme.js';

export type { CSSProperties } from './styling/style.js';
export type { ClassValue } from './styling/class.js';
export { cls } from './styling/class.js';

export type { ThemeColors, ThemeSpacing, ThemeRadius, ThemeFontSize, ThemeShadow, ThemeScreens, ThemeContainers } from './styling/default-theme.js';

export { VirtualList, RecycleList } from './collections/lists.js';
export type { VirtualListProps, RecycleListProps } from './collections/lists.js';
export type { ScrollElement, VirtualListElement, ListAlign } from './dom/dom-types.js';
export type { InputElement, TextAreaElement, InputEvent, CompositionEvent, ClipboardEvent, StaticRange } from './dom/dom-types.js';
export type { InputFilter } from './text-input/filters.js';
export { layoutFlowchart } from './graphics/layout-flowchart.js';
export { layoutLatex } from './graphics/layout-math.js';
export type { DiagramNode, DiagramEdge, FlowchartLayout, MathGlyph, MathPath, MathLayout } from './host/protocol/contract.js';
export { renderSelected as render, requestAnimationFrame, cancelAnimationFrame } from '#host';
export type { WindowOptions } from './window/surface.js';
export type { LinkActivationService } from './interaction/link.js';
export { variants } from './styling/variants.js';
export type { RecipeOverride, RecipeOverrides, OverrideFragment } from './styling/variants.js';
export type { AnchorPlacement, ElementKind } from './host/protocol/contract.js';
export type { MenuAnchor } from './host/native/native-menu.js';
export type { Element, Event, KeyboardEvent, PointerEvent, PointerType, MouseEvent, WheelEvent, FocusEvent, WheelPhase, DOMRect } from './dom/dom-types.js';
export type { BaseProps } from './types.js';
export type { StyleProperty, StyleValue } from './styling/style.js';
export type { ElementProps } from './runtime/runtime.js';
export type { MotionValue } from './motion/values.js';
export type { Navigation } from './dom/dom-types.js';
export { ResizeObserver } from './runtime/resize.js';
// `letterCase` is the filter's public name: `transform` is the motion helper in '@lapisui/core/motion'.
export { charset, mask, maxLength, singleLine, letterCase } from './text-input/filters.js';
