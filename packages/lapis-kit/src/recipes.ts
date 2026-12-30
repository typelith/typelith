// Keep arguments JSON literals so the manifest builder never executes package code.
import { variants, type ClassValue, type RecipeOverrides } from '@lapisui/core';
import type { CheckboxClasses, SliderClasses, SwitchClasses, ButtonProps } from './controls.js';

interface Overrides { class?: ClassValue }
interface InputChoice extends Overrides { multiline?: boolean }

export const buttonVariants: (props?: ButtonProps, override?: RecipeOverrides) => ClassValue = variants({
  "name": "Button",
  "base": "shrink-0 flex flex-row items-center justify-center gap-2 font-medium transition duration-150 ease-spring-snappy active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg disabled:opacity-50",
  "variants": {
    "variant": {
      "primary": "bg-primary text-primary-fg hover:bg-primary/90 shadow-xs",
      "secondary": "bg-secondary text-secondary-fg hover:bg-secondary/80",
      "outline": "border border-border bg-surface text-fg hover:bg-accent hover:text-accent-fg",
      "ghost": "text-fg hover:bg-accent hover:text-accent-fg",
      "destructive": "bg-destructive text-destructive-fg hover:bg-destructive/90"
    },
    "size": {
      "sm": "touch-target h-control-sm px-3 text-xs rounded-md",
      "md": "h-control-md px-4 text-control rounded-lg",
      "lg": "h-control-lg px-6 text-base rounded-xl",
      "icon": "size-control-md rounded-lg"
    }
  },
  "defaultVariants": { "variant": "primary", "size": "md" }
});

export const inputVariants: (props?: InputChoice, override?: RecipeOverrides) => ClassValue = variants({
  "name": "Input",
  "base": "border border-input rounded-lg bg-bg text-fg px-3 text-control caret-caret placeholder:text-muted-fg focus:border-ring focus:ring-2 focus:ring-ring disabled:opacity-50 aria-[invalid=true]:border-destructive",
  "variants": {"multiline":{"true":"min-h-24 py-3","false":"h-control-md"}},
  "defaultVariants": {"multiline":false}
});

export const switchVariants: (props?: Overrides & { classes?: SwitchClasses }, override?: RecipeOverrides) => SwitchClasses = variants({
  "name": "Switch",
  "variants": {},
  "slots": {
    "root":"touch-target w-11 h-6 p-0.5 bg-input rounded-full aria-checked:bg-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg disabled:opacity-50 transition",
    "thumb":"size-5 rounded-full bg-bg shadow-xs data-[state=checked]:translate-x-5 transition ease-spring-snappy"
  }
});

export const checkVariants: (props?: Overrides & { classes?: CheckboxClasses }, override?: RecipeOverrides) => CheckboxClasses = variants({
  "name": "Checkbox",
  "variants": {},
  "slots":{
    "root":"touch-target size-5 flex items-center justify-center rounded-md border border-input bg-bg data-[state=checked]:bg-primary data-[state=checked]:border-primary data-[state=indeterminate]:bg-primary data-[state=indeterminate]:border-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg disabled:opacity-50",
    "indicator":"group/check flex items-center justify-center text-primary-fg"
  }
});

export const sliderVariants: (props?: Overrides & { classes?: SliderClasses }, override?: RecipeOverrides) => SliderClasses = variants({
  "name": "Slider",
  "variants": {},
  "slots":{
    "root":"relative flex flex-col w-full h-6 min-h-hit-min justify-center data-[orientation=vertical]:h-40 data-[orientation=vertical]:w-6 data-[orientation=vertical]:min-w-hit-min data-[orientation=vertical]:items-center data-disabled:opacity-50",
    "track":"relative w-full h-1.5 bg-muted rounded-full data-[orientation=vertical]:w-1.5 data-[orientation=vertical]:h-full",
    "range":"h-1.5 bg-primary rounded-full data-[orientation=vertical]:w-full",
    "thumb":"touch-target size-4 bg-bg rounded-full border-2 border-primary shadow-xs focus-visible:ring-2 focus-visible:ring-ring data-[orientation=horizontal]:-translate-x-2 data-[orientation=vertical]:translate-y-2"
  }
});

export const dialogVariants = variants({
  "name": "Dialog",
  "variants": {},
  "slots":{
    "overlay":"absolute inset-0 bg-overlay transition starting:opacity-0 ending:opacity-0",
    "content":"absolute flex flex-col inset-x-0 mx-auto top-1/4 max-h-2/3 w-72 gap-3 p-5 overflow-y-auto border border-border bg-popover text-popover-fg rounded-xl shadow-lg transition starting:opacity-0 ending:opacity-0",
    "title":"shrink-0 text-lg font-semibold text-popover-fg",
    "description":"text-sm text-muted-fg",
    "actions":"shrink-0 flex flex-row justify-end gap-2 mt-2",
    "ok":"bg-primary text-primary-fg",
    "cancel":"bg-secondary text-secondary-fg"
  }
});

export const toastVariants = variants({
  "name": "Toast",
  "slots":{
    "root":"absolute flex flex-col gap-2 w-72",
    "toast":"flex flex-col rounded-xl bg-popover border border-border p-4 gap-1 shadow-lg data-[type=error]:border-destructive",
    "title":"text-control font-semibold text-popover-fg pr-5 wrap-anywhere",
    "description":"text-sm text-muted-fg wrap-anywhere",
    "action":"rounded-md bg-primary text-primary-fg px-3 text-control h-control-sm min-h-hit-min",
    "close":"flex items-center justify-center touch-target absolute right-2 top-2 size-6 text-muted-fg"
  },
  "variants":{"position":{
    "top-left":"top-4 left-4",
    "top-center":"top-4 left-1/2 -translate-x-36",
    "top-right":"top-4 right-4",
    "bottom-left":"bottom-4 left-4",
    "bottom-center":"bottom-4 left-1/2 -translate-x-36",
    "bottom-right":"bottom-4 right-4"
  }}
});

// One slot per part until the recipe rewrite (S5) gives each part its own named recipe; partsOf() applies its overrides.
export const partsVariants = variants({
  "name": "Parts",
  "variants": {},
  "slots":{
    "group":"flex flex-row gap-1 rounded-lg p-1 bg-muted",
    "option":"flex flex-row items-center justify-center px-3 text-control h-control-sm min-h-hit-min rounded-md text-muted-fg aria-pressed:bg-bg aria-pressed:text-fg aria-pressed:shadow-xs focus-visible:ring-2 focus-visible:ring-ring",
    "column":"flex flex-col gap-2",
    "form":"flex flex-col gap-4",
    "label":"text-sm text-fg font-medium",
    "hint":"text-xs text-muted-fg",
    "error":"text-xs text-destructive",
    "radio":"touch-target group/radio relative flex flex-row items-center gap-2 pl-9 pr-3 h-control-md rounded-lg border border-input text-control text-fg aria-checked:border-primary aria-checked:bg-secondary focus-visible:ring-2 focus-visible:ring-ring",
    "circle":"absolute left-3 inset-y-0 my-auto size-4 rounded-full border border-input bg-bg group-data-[state=checked]/radio:border-primary",
    "dot":"absolute left-4 inset-y-0 my-auto size-2 rounded-full bg-primary",
    "icon":"size-4 shrink-0",
    "message":"text-popover-fg",
    "check":"size-4 group-data-[state=indeterminate]/check:hidden",
    "minus":"hidden size-4 group-data-[state=indeterminate]/check:block",
    "trigger":"group/trigger flex flex-row items-center justify-between h-control-md px-3 gap-2 rounded-lg border border-input bg-bg text-control text-fg data-placeholder:text-muted-fg hover:bg-accent focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
    "popup":"flex flex-col outline-none p-2 gap-1 rounded-lg border border-border bg-popover text-control text-popover-fg shadow-md",
    "item":"group/item relative flex flex-row items-center h-8 min-h-hit-min shrink-0 px-2 rounded-md text-popover-fg hover:bg-accent focus:bg-accent data-highlighted:bg-accent aria-selected:bg-secondary data-disabled:opacity-50 outline-none",
    "choice":"pr-8",
    "chosen":"absolute right-2 inset-y-0 my-auto size-4 hidden group-data-[state=checked]/item:block",
    "mark":"absolute right-2 inset-y-0 my-auto size-4",
    "value":"truncate",
    "down":"size-4 shrink-0 text-muted-fg transition group-data-[state=open]/trigger:rotate-180",
    "right":"ml-auto size-4 shrink-0 text-muted-fg",
    "arrow":"size-2 bg-popover rotate-45 border-border data-[side=bottom]:border-t data-[side=bottom]:border-l data-[side=top]:border-r data-[side=top]:border-b data-[side=right]:border-b data-[side=right]:border-l data-[side=left]:border-t data-[side=left]:border-r",
    "tip":"rounded-md px-3 py-2 bg-primary text-primary-fg text-xs shadow-xs",
    "rows":"flex flex-col gap-1",
    "sheet":"absolute flex flex-col p-5 gap-3 bg-surface text-fg shadow-lg data-[direction=bottom]:bottom-0 data-[direction=bottom]:w-full data-[direction=bottom]:rounded-t-xl data-[direction=top]:top-0 data-[direction=top]:w-full data-[direction=top]:rounded-b-xl data-[direction=left]:left-0 data-[direction=left]:h-full data-[direction=left]:w-72 data-[direction=right]:right-0 data-[direction=right]:h-full data-[direction=right]:w-72",
    "progress":"w-full h-2 bg-muted overflow-hidden rounded-full",
    "fill":"h-full bg-primary rounded-full",
    "list":"relative flex flex-row gap-1 p-1 bg-muted rounded-lg data-[orientation=vertical]:flex-col",
    "tab":"relative z-10 flex flex-row items-center justify-center px-3 h-control-md rounded-md text-control text-muted-fg aria-selected:text-fg focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
    "indicator":"absolute bg-bg rounded-md shadow-xs transition ease-spring-smooth",
    "section":"border-b border-border py-2",
    "header":"group/trigger flex flex-row items-center justify-between gap-2 h-control-md px-2 text-control text-fg font-medium hover:bg-muted rounded-md",
    "panel":"text-sm text-muted-fg py-3 px-2",
    "scroll":"rounded-lg bg-surface",
    "scrollbar":"group/scrollbar w-2 flex flex-col items-end",
    "scrollbar-thumb":"w-1 shrink-0 rounded-full bg-input group-hover/scrollbar:w-2 group-hover/scrollbar:bg-muted-fg",
    "swipe":"border border-border bg-card text-card-fg rounded-lg p-3",
    "card":"flex flex-col rounded-xl border border-border p-5 gap-3 bg-card text-card-fg shadow-xs",
    "badge":"w-fit rounded-full bg-secondary text-secondary-fg px-2 py-1 text-xs font-medium",
    "avatar":"flex rounded-full size-10 overflow-hidden bg-muted text-muted-fg items-center justify-center",
    "skeleton":"w-full bg-border rounded-md h-5 animate-pulse",
    "spinner":"size-5 border-2 border-primary border-t-0 rounded-full animate-spin",
    "empty":"flex flex-col items-center justify-center gap-2 p-6 text-muted-fg",
    "separator":"h-px self-stretch shrink-0 bg-border data-[orientation=vertical]:w-px data-[orientation=vertical]:h-full",
    "kbd":"rounded-md border border-border text-xs bg-muted text-muted-fg px-2 py-1",
    "row":"flex flex-row items-center gap-3 p-3 bg-card text-card-fg border-b border-border",
    "viewport":"overflow-hidden rounded-xl bg-surface",
    "slides":"flex flex-row w-full",
    "slide":"w-full shrink-0 p-4 text-fg"
  }
});
export const parts = partsVariants();
