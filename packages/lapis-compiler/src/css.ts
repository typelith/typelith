import { WEB_SHADOW, shadowSlots } from "@lapisui/core/compiler-contracts";
// Browser styles from the same resolved records used by the Rust host.
import { ENUMS } from "./style-props.js";
import { DISPLAY, CURSOR, OVERSCROLL, OVERFLOW_WRAP, WORD_BREAK, TEXT_ALIGN, TEXT_DECORATION, FONT_VARIANT_NUMERIC, PAD_MODE, BIT, BIT2, BIT3, BIT4, STATE, STATE2, SCREEN_NAMES, ATTR_BIT0, GROUP_BIT0, propertyBits, onlyBit, conditionKey, webOf, VERTICAL_ALIGN, DECORATION_STYLE, UNDERLINE_OFFSET_AUTO, spacingClass, MAX_W } from "./style.js";
import type { ScaleValue, StyleRegistry, StyleProps, StyleRec, StyleCond } from "./style.js";

interface AnimationCss {
  name: string;
  value: string;
  frames: string;
}
// animation field 1..4 (ANIMATION in style.ts): the declaration and the keyframes it needs (written once, only when used)
const ANIMATION_CSS = new Map<number, AnimationCss>([
  [1, { name: "lapis-spin", value: "lapis-spin 1s linear infinite", frames: "@keyframes lapis-spin{to{rotate:360deg}}" }],
  [2, { name: "lapis-ping", value: "lapis-ping 1s cubic-bezier(0,0,0.2,1) infinite", frames: "@keyframes lapis-ping{75%,100%{scale:2;opacity:0}}" }],
  [3, { name: "lapis-pulse", value: "lapis-pulse 2s cubic-bezier(0.4,0,0.6,1) infinite", frames: "@keyframes lapis-pulse{50%{opacity:.5}}" }],
  [4, { name: "lapis-bounce", value: "lapis-bounce 1s infinite", frames: "@keyframes lapis-bounce{0%,100%{transform:translateY(-25%);animation-timing-function:cubic-bezier(0.8,0,1,1)}50%{transform:none;animation-timing-function:cubic-bezier(0,0,0.2,1)}}" }],
]);
// the screen variants' state bits, in SCREEN_NAMES order (sm md lg xl 2xl)
const SCREEN_BITS: readonly number[] = [STATE.sm, STATE.md, STATE.lg, STATE.xl, STATE["2xl"]];
// pseudo-classes of the node's own state bits (STATE) and of the second state word (STATE2)
// The headless Button is a div with role button, so disabled: also matches a [disabled] attribute (`:disabled` never matches
// a div) and active: also matches the data-active the Web host sets while Space is held on it (browsers set :active only on <button>).
const PSEUDO_LO: readonly (readonly [number, string])[] = [[STATE.hover, ":hover"], [STATE.active, ":is(:active,[data-active])"], [STATE.focus, ":focus"], [STATE.focusVisible, ":focus-visible"], [STATE.disabled, ":is(:disabled,[disabled])"]];
const PSEUDO_HI: readonly (readonly [number, string])[] = [[STATE2.focusWithin, "focus-within"], [STATE2.checked, "checked"], [STATE2.first, "first-child"], [STATE2.last, "last-child"], [STATE2.odd, "nth-child(odd)"], [STATE2.even, "nth-child(even)"], [STATE2.empty, "empty"]];

const color = (value: number): string => "#" + (value >>> 0).toString(16).padStart(8, "0");
const escape = (value: string): string => value.replace(/[^a-zA-Z0-9_-]/g, (ch) => "\\" + ch).replace(/^[0-9]/, (ch) => "\\3" + ch + " ");
const kebab = (value: string): string => value.replace(/[A-Z]/g, (ch) => "-" + ch.toLowerCase());

// the mask field and bit table a property bit name belongs to (mask for BIT and for names in no table)
function maskOf(name: string): string {
  return BIT2[name] !== undefined ? "mask2" : BIT3[name] !== undefined ? "mask3" : BIT4[name] !== undefined ? "mask4" : "mask";
}
function bitOf(name: string): number | undefined {
  return BIT2[name] ?? BIT3[name] ?? BIT4[name] ?? BIT[name];
}

function spellings(codes: Record<string, number>): string[] {
  const names: string[] = [];
  for (const name of Object.keys(codes)) names[codes[name]!] ??= name;
  return names;
}
const enums: readonly (readonly [string, string, readonly string[]])[] = [
  ["display", "display", spellings(DISPLAY)], ["dir", "flexDirection", spellings(ENUMS["flexDirection"]!)], ["align", "alignItems", spellings(ENUMS["alignItems"]!)],
  ["justify", "justifyContent", spellings(ENUMS["justifyContent"]!)], ["self", "alignSelf", spellings(ENUMS["alignSelf"]!)],
  ["wrap", "flexWrap", spellings(ENUMS["flexWrap"]!)], ["alignContent", "alignContent", spellings(ENUMS["alignContent"]!)],
  ["position", "position", spellings(ENUMS["position"]!)], ["overflowX", "overflowX", spellings(ENUMS["overflowX"]!)], ["overflowY", "overflowY", spellings(ENUMS["overflowY"]!)],
  ["overscrollBehaviorX", "overscrollBehaviorX", spellings(OVERSCROLL)], ["overscrollBehaviorY", "overscrollBehaviorY", spellings(OVERSCROLL)],
  // overflow-anchor-end is native end pinning; the browser keeps auto anchoring and lists pin the end in TS.
  ["containerType", "containerType", spellings(ENUMS["containerType"]!)], ["fieldSizing", "fieldSizing", spellings(ENUMS["fieldSizing"]!)], ["overflowAnchor", "overflowAnchor", ["auto", "none", "auto"]],
  ["pointerEvents", "pointerEvents", ["auto", "none"]], ["cursor", "cursor", CURSOR], ["visibility", "visibility", ["visible", "hidden"]], ["userSelect", "userSelect", ["auto", "none", "text", "all"]],
  ["whitespace", "whiteSpace", spellings(ENUMS["whiteSpace"]!)], ["overflowWrap", "overflowWrap", spellings(OVERFLOW_WRAP)], ["wordBreak", "wordBreak", spellings(WORD_BREAK)], ["textAlign", "textAlign", spellings(TEXT_ALIGN)], ["fontStyle", "fontStyle", ["normal", "italic"]], ["textDecoration", "textDecorationLine", spellings(TEXT_DECORATION)], ["fontVariantNumeric", "fontVariantNumeric", [...spellings(FONT_VARIANT_NUMERIC), "tabular-nums", "tabular-nums"]], ["textOverflow", "textOverflow", spellings(ENUMS["textOverflow"]!)], ["objectFit", "objectFit", spellings(ENUMS["objectFit"]!)],
];

function declarations(props: StyleProps, registry: StyleRegistry, token: string, refs?: readonly number[]): string {
  const result: string[] = [];
  const used = new Set<string>();
  const pieces = token.split(":");
  const base = pieces[pieces.length - 1]!;
  // a name missing from every table reads bit 0 of mask (1 << undefined is 1 << 0)
  const has = (name: string): boolean => (props[maskOf(name)]! & (1 << (bitOf(name) ?? 0))) !== 0;
  const add = (key: string, value: string | number | undefined): void => {
    result.push(kebab(key) + ":" + String(value));
  };
  const assign = (name: string, key: string, value: string | number | undefined): void => {
    if (has(name)) {
      used.add(name);
      add(key, value);
    }
  };
  const length = (name: string, field: string, mode = 1): string => {
    const hi = BIT2[name] !== undefined;
    const bit = 1 << (hi ? BIT2[name]! : BIT[name]!);
    const n = props[field]!;
    // max-width and max-height take no `auto`: `max-w-none` is `none`
    if (mode === 0 || (mode === 9 && /^mar[TRBL]$/.test(name))) return name === "maxW" || name === "maxH" ? "none" : "auto";
    if (mode === PAD_MODE.safe || mode === PAD_MODE.keyboard) {
      const side = name === "padT" ? "top" : name === "padR" ? "right" : name === "padB" ? "bottom" : "left";
      const safe = "env(safe-area-inset-" + side + ", 0px)";
      const inset = mode === PAD_MODE.keyboard ? "max(" + safe + ", env(keyboard-inset-height, 0px))" : safe;
      return n === 0 ? inset : "calc(" + inset + " + " + n + "px)";
    }
    if (mode === 2) return n * 100 + "%";
    if (mode === 3) return "fit-content";
    if (mode === 4) return n * 100 + "vw";
    if (mode === 5) return n * 100 + "vh";
    if (mode === 6) return "min-content";
    if (mode === 7) return "max-content";
    if (mode === 8) {
      const terms = registry.calcs.list[n]!;
      return "calc(" + terms.map((v, i) => (v === 0 ? "" : i === 0 ? v + "px" : i === 1 ? v * 100 + "%" : i === 2 ? v * 100 + "vw" : i === 3 ? v * 100 + "vh" : v / 16 + "rem")).filter((t) => t !== "").join(" + ") + ")";
    }
    const fallback = props[hi ? "remM2" : "remM"]! & bit ? n / 16 + "rem" : props[hi ? "dpxM2" : "dpxM"]! & bit ? `calc(${n}px / var(--lapis-dpr, 1))` : n + "px";
    const spacing = spacingClass.exec(base);
    // (a max-w step keeps its own size where a spacing name is the same, as natively)
    if (spacing && !(name === "maxW" && MAX_W[spacing[1]!] !== undefined) && registry.scales.spacing.has(spacing[1]!)) {
      const variable = `var(${escape("--spacing-" + spacing[1]!)}, ${fallback.startsWith("-") ? fallback.slice(1) : fallback})`;
      return base.startsWith("-") ? `calc(-1 * ${variable})` : variable;
    }
    if (name === "radius") {
      const key = base === "rounded" ? "" : base.slice("rounded-".length);
      if (registry.scales.radius.has(key)) return `var(${escape("--radius-" + (key || "default"))}, ${fallback})`;
    }
    if (name === "font" && field === "fontSize" && base.startsWith("text-") && registry.scales.fontSize.has(base.slice(5))) return `var(${escape("--fontSize-" + base.slice(5))}, ${fallback})`;
    return fallback;
  };
  const lengths: readonly (readonly [string, string, string, string])[] = [
    ["w", "width", "w", "wMode"], ["h", "height", "h", "hMode"], ["minW", "minWidth", "minW", "minWMode"], ["maxW", "maxWidth", "maxW", "maxWMode"],
    ["minH", "minHeight", "minH", "minHMode"], ["maxH", "maxHeight", "maxH", "maxHMode"], ["basis", "flexBasis", "basis", "basisMode"],
    ["insetT", "top", "insetT", "insetTMode"], ["insetR", "right", "insetR", "insetRMode"], ["insetB", "bottom", "insetB", "insetBMode"], ["insetL", "left", "insetL", "insetLMode"],
  ];
  for (const [name, key, field, mode] of lengths) assign(name, key, length(name, field, props[mode]!));
  const boxes: readonly (readonly [string, string])[] = [["padT", "paddingTop"], ["padR", "paddingRight"], ["padB", "paddingBottom"], ["padL", "paddingLeft"], ["marT", "marginTop"], ["marR", "marginRight"], ["marB", "marginBottom"], ["marL", "marginLeft"], ["gapX", "columnGap"], ["gapY", "rowGap"]];
  for (const [name, key] of boxes) assign(name, key, length(name, name, props[name + "Mode"] || 1));
  const widths: readonly (readonly [string, string])[] = [["borderW", "borderWidth"], ["radius", "borderRadius"], ["outlineW", "outlineWidth"], ["outlineOffset", "outlineOffset"]];
  for (const [name, key] of widths) assign(name, key, length(name, name));
  if (has("borderW")) add("borderStyle", "solid");
  // single corners: border-*-radius like Tailwind (the logical rounded-s / -e / -ss … map to the physical corners: native is LTR only)
  const corners: readonly (readonly [string, string])[] = [["radiusTL", "borderTopLeftRadius"], ["radiusTR", "borderTopRightRadius"], ["radiusBR", "borderBottomRightRadius"], ["radiusBL", "borderBottomLeftRadius"]];
  corners.forEach(([name, key], k) => {
    if (!has(name)) return;
    used.add(name);
    const n = props[name]!;
    const scale = props["cornerScale"] ?? 0;
    const fallback = scale & (1 << k) ? n / 16 + "rem" : scale & (16 << k) ? `calc(${n}px / var(--lapis-dpr, 1))` : n + "px";
    const side = /^rounded-(?:tl|tr|br|bl|ss|se|ee|es|t|r|b|l|s|e)(?:-(.+))?$/.exec(base);
    const scaleKey = side ? (side[1] ?? "") : undefined;
    add(key, scaleKey !== undefined && registry.scales.radius.has(scaleKey) ? `var(${escape("--radius-" + (scaleKey || "default"))}, ${fallback})` : fallback);
  });
  const borders: readonly (readonly [string, string])[] = [["borderT", "Top"], ["borderR", "Right"], ["borderB", "Bottom"], ["borderL", "Left"]];
  for (const [name, side] of borders) {
    if (has(name)) {
      used.add(name);
      add("border" + side + "Width", props[name]! + "px");
      add("border" + side + "Style", "solid");
    }
  }
  if (has("outlineW")) add("outlineStyle", "solid");
  const match = /^(?:bg|text|border|ring-offset|ring|caret|outline|decoration|fill|stroke)-(.+)$/.exec(base);
  const colorKey = match ? match[1]!.split("/")[0] : undefined;
  const themed = colorKey !== undefined && colorKey !== "" && registry.scales.colors.has(colorKey);
  const colorValue = (value: number): string => {
    if (!themed) return color(value);
    const ck = colorKey!;
    const suffix = match![1]!.slice(ck.length);
    const fallback = color(registry.scales.colors.get(ck)!.light);
    const variable = `var(--color-${ck}, ${fallback})`;
    if (!suffix) return variable;
    const raw = suffix.slice(1);
    // Use the native TokenRange alpha byte, including for translucent provider overrides.
    const pct = refs?.length ? (refs[0]! & 255) * 100 / 255
      : raw.startsWith("[") ? Number(raw.slice(1, -1)) * 100 : Number(raw);
    return `color-mix(in oklab, ${variable} ${pct}%, transparent)`;
  };
  const colors: readonly (readonly [string, string])[] = [["bg", "backgroundColor"], ["color", "color"], ["borderColor", "borderColor"], ["outlineColor", "outlineColor"], ["caretColor", "caretColor"], ["textDecorationColor", "textDecorationColor"]];
  for (const [name, key] of colors) assign(name, key, colorValue(props[name]!));
  // fill / stroke (0 = none, 1 = currentColor, as PAINT_* in style.ts) and stroke-width; CSS fill / stroke inherit as in SVG
  for (const name of ["fill", "stroke"]) assign(name, name, props[name] === 0 ? "none" : props[name] === 1 ? "currentColor" : colorValue(props[name]!));
  assign("strokeWidth", "strokeWidth", props["strokeWidth"]);
  const numbers: readonly (readonly [string, string])[] = [["grow", "flexGrow"], ["shrink", "flexShrink"], ["opacity", "opacity"], ["weight", "fontWeight"], ["zIndex", "zIndex"]];
  for (const [name, key] of numbers) assign(name, key, props[name]);
  assign("letterSpacing", "letterSpacing", props["letterSpacing"]! + "em");
  // line-clamp: like Tailwind, -webkit-box + -webkit-line-clamp; none goes back to a block box (overflow is written by overflowX / overflowY)
  if (has("lineClamp")) {
    used.add("lineClamp");
    if (props["lineClamp"]! > 0) {
      add("display", "-webkit-box");
      add("WebkitBoxOrient", "vertical");
      add("WebkitLineClamp", props["lineClamp"]);
    } else {
      add("display", "block");
      add("WebkitBoxOrient", "horizontal");
      add("WebkitLineClamp", "unset");
    }
  }
  // CSS grid: N even tracks; a span is `span n / span n` (0 = 1) and full is the whole line range
  for (const [name, key] of [["gridCols", "gridTemplateColumns"], ["gridRows", "gridTemplateRows"]] as const) {
    if (has(name)) { used.add(name); add(key, props[name]! === 0 ? "none" : `repeat(${props[name]}, minmax(0, 1fr))`); }
  }
  for (const [name, key] of [["colSpan", "gridColumn"], ["rowSpan", "gridRow"]] as const) {
    if (has(name)) { used.add(name); const n = props[name]!; add(key, n < 0 ? "1 / -1" : `span ${n} / span ${n}`); }
  }
  for (const [name, key, values] of enums) assign(name, key, values[props[name]!]);
  if (has("font")) {
    used.add("font");
    add("fontSize", length("font", "fontSize"));
    const line = length("font", "lineHeight"), name = base.slice("text-".length);
    add("lineHeight", registry.scales.coarseFontSize.has(name) ? `var(${escape("--lineHeight-" + name)}, ${line})` : line);
  }
  // vertical-align and text-decoration-* (CSS properties of the same names, effective on nested inline spans)
  if (has("verticalAlign")) {
    used.add("verticalAlign");
    add("verticalAlign", props["verticalAlign"] === 8 ? props["verticalAlignLen"]! + "px" : VERTICAL_ALIGN[props["verticalAlign"]!]);
  }
  if (has("textDecorationStyle")) {
    used.add("textDecorationStyle");
    add("textDecorationStyle", DECORATION_STYLE[props["textDecorationStyle"]!]);
  }
  if (has("textDecorationThickness")) {
    used.add("textDecorationThickness");
    add("textDecorationThickness", props["textDecorationThickness"]! < 0 ? "auto" : props["textDecorationThickness"]! + "px");
  }
  if (has("textUnderlineOffset")) {
    used.add("textUnderlineOffset");
    add("textUnderlineOffset", props["textUnderlineOffset"] === UNDERLINE_OFFSET_AUTO ? "auto" : props["textUnderlineOffset"]! + "px");
  }
  assign("leading", "lineHeight", props["leadingMode"] === 2 ? props["leading"] : length("leading", "leading"));
  // CSS independent transform properties compose across utility classes.
  if (has("translate") || has("translateY")) {
    if (has("translate")) {
      used.add("translate");
      add("--lapis-tx", length("translate", "tx"));
    }
    if (has("translateY")) {
      used.add("translateY");
      add("--lapis-ty", length("translateY", "ty"));
    }
    add("translate", "var(--lapis-tx, 0px) var(--lapis-ty, 0px)");
  }
  assign("rotate", "rotate", props["rotate"]! + "deg");
  if (has("scaleX") || has("scaleY")) {
    if (has("scaleX")) {
      used.add("scaleX");
      add("--lapis-sx", props["scaleX"]);
    }
    if (has("scaleY")) {
      used.add("scaleY");
      add("--lapis-sy", props["scaleY"]);
    }
    add("scale", "var(--lapis-sx, 1) var(--lapis-sy, 1)");
  }
  if (has("shadow")) {
    used.add("shadow");
    const slot = props["shadow"]!;
    const fallback = WEB_SHADOW.get(slot) ?? WEB_SHADOW.get(0)!;
    add("--lapis-shadow", shadowSlots[slot] ? "var(--shadow-" + shadowSlots[slot] + "," + fallback + ")" : fallback);
  }
  const rings: readonly (readonly [string, string])[] = [["ringW", "--lapis-ring-width"], ["ringOffsetW", "--lapis-ring-offset"]];
  for (const [name, key] of rings) assign(name, key, length(name, name));
  const ringColors: readonly (readonly [string, string])[] = [["ringColor", "--lapis-ring-color"], ["ringOffsetColor", "--lapis-ring-offset-color"]];
  for (const [name, key] of ringColors) assign(name, key, colorValue(props[name]!));
  if (["shadow", "ringW", "ringColor", "ringOffsetW", "ringOffsetColor"].some(has)) add("boxShadow", "0 0 0 var(--lapis-ring-offset, 0px) var(--lapis-ring-offset-color, #fff), 0 0 0 calc(var(--lapis-ring-offset, 0px) + var(--lapis-ring-width, 0px)) var(--lapis-ring-color, currentColor), var(--lapis-shadow, 0 0 #0000)");
  if (has("transition")) {
    const properties = ["background-color,color,border-color", "opacity", "box-shadow", "transform,translate,scale,rotate", "width,height"];
    const bits = props["transition"]!;
    assign("transition", "transitionProperty", properties.filter((_, i) => bits & (1 << i)).join(",") || "none");
    add("transitionDuration", "var(--lapis-duration,var(--lapis-spring-duration,150ms))");
    add("transitionTimingFunction", "var(--lapis-ease,cubic-bezier(0.4,0,0.2,1))");
  }
  assign("duration", "--lapis-duration", props["duration"] + "ms");
  assign("delay", "transitionDelay", props["delay"] + "ms");
  if (has("ease")) {
    const code = props["ease"]!;
    let timing = ["linear","ease-in","ease-out","ease-in-out","ease"][code];
    if (code === 5) timing = "cubic-bezier(" + [props["ex1"],props["ey1"],props["ex2"],props["ey2"]].join(",") + ")";
    if (code === 6) {
      // Unit-step response using the same normalized frequency and damping as spring_param.
      const z = Math.max(0.05, Math.min(1, 1 - props["ex1"]!)), w = Math.sqrt(1-z*z);
      const samples:string[] = [];
      for (let i=0;i<32;i++) {
        const t = i / 32 * 2 * Math.PI / 1.2;
        const response = w === 0 ? 1+t : Math.cos(w*t) + z/w*Math.sin(w*t);
        samples.push(String(Math.round((1-Math.exp(-z*t)*response)*10000)/10000));
      }
      timing = "linear(" + samples.join(",") + ",1)";
    }
    add("--lapis-spring-duration", code === 6 && props["ey1"] ? props["ey1"] + "ms" : "initial");
    assign("ease", "--lapis-ease", timing);
  }
  // animate-spin / ping / pulse / bounce (Tailwind v4's names and parameters); theme animations carry native keyframe ids and are native-only.
  if (has("animation")) {
    used.add("animation");
    const code = props["animation"]!;
    const css = ANIMATION_CSS.get(code);
    if (code === 0) add("animation", "none");
    else if (css) add("animation", css.value);
    else throw new Error(`Web CSS extraction does not support '${token}' (animation): keyframes of the theme are native-only; use motion components`);
  }
  // Web-only declarations (no native field): written as they are.
  const web = webOf(props) ?? {};
  for (const key of Object.keys(web)) {
    const value = web[key]!;
    if (key.charAt(0) === "@") {
      result.push(value);
      continue;
    }
    add(key, value);
    if (/^border-(top|right|bottom|left)-width$/.test(key)) add(key.replace("width", "style"), "solid");
  }
  // fontFamily is the native face (0 sans, 1 mono); on the Web the font-family declaration above carries the whole stack.
  if (has("fontFamily")) used.add("fontFamily");

  if (has("touchMin")) { // read by the host at a touch (web-touch.ts)
    used.add("touchMin");
    add("--lapis-touch-min", `var(--spacing-hit-min, ${props["touchMin"]!}px)`);
  }
  // Markers only affect selectors, not declarations.
  used.add("groups");
  used.add("peers");
  for (const table of [BIT, BIT2, BIT3, BIT4]) for (const name of Object.keys(table)) if (has(name) && !used.has(name)) throw new Error(`Web CSS extraction does not support '${token}' (${name}); use motion components for animations`);
  return result.join(";");
}

interface Condition {
  selector: string;
  media: string[];
  container: string[];
  dark: boolean;
  starting: boolean;
}

function condition(registry: StyleRegistry, record: StyleCond, selector: string): Condition {
  const media: string[] = [];
  // Conditions on other elements, each with its combinator. All of a condition is inside :where(): the order of the rules decides between
  // two classes, as natively, and a breakpoint has no selector that could outweigh hover:.
  let prefix = "";
  let suffix = "";
  const simple = (lo: number, hi: number, state = 0): string => {
    let text = "";
    for (const [bit, pseudo] of PSEUDO_LO) if (lo & bit) text += pseudo;
    for (const [bit, pseudo] of PSEUDO_HI) if (hi & bit) text += ":" + pseudo;
    for (let i = 0; i < registry.attrVariants.length; i++) {
      if (lo & (1 << (ATTR_BIT0 + i))) {
        const parts = registry.attrVariants[i]!.split("=");
        const value = parts.slice(1);
        text += "[" + parts[0]! + (value.length ? "=" + JSON.stringify(value.join("=")) : "") + "]";
      }
    }
    // data-[state=X] compares by value (plan S6.2 (b)); on the Web it is the same attribute selector.
    if (state) text += "[data-state=" + JSON.stringify(registry.stateValues[state - 1]!) + "]";
    return text;
  };
  suffix += simple(record.req, record.req2, record.stateEq ?? 0);
  for (let bit = 0; bit < 32; bit++) {
    const low = record.forbid & (1 << bit);
    const high = record.forbid2 & (1 << bit);
    const forbidden = simple(low, high);
    if (forbidden) suffix += ":not(" + forbidden + ")";
  }
  const dark = (record.req & STATE.dark) !== 0;
  SCREEN_NAMES.forEach((_, i) => {
    const bit = SCREEN_BITS[i]!;
    if (record.req & bit) media.push(`(min-width: ${registry.scales.screens[i]!}px)`);
    if (record.forbid & bit) media.push(`(width < ${registry.scales.screens[i]!}px)`);
  });
  // Container queries: bit k of reqContainer = width >= containers[k], forbidContainer = width < containers[k]; bit 31 = any container.
  const sizes = [...registry.scales.containers.values()];
  const container: string[] = [];
  sizes.forEach((size, k) => {
    if (record.reqContainer & (1 << k)) container.push(`(min-width: ${size}px)`);
    if (record.forbidContainer & (1 << k)) container.push(`(width < ${size}px)`);
  });
  // hover: is a mouse's or a trackpad's: a touch screen keeps :hover on what was tapped
  const hovered = record.req | registry.groupVariants.reduce((bits, variant, i) => record.req2 & (1 << (GROUP_BIT0 + i)) ? bits | variant[2] : bits, 0);
  if (hovered & STATE.hover) media.push("(hover: hover)");
  if (record.req2 & STATE2.motionReduce) media.push("(prefers-reduced-motion: reduce)");
  if (record.forbid2 & STATE2.motionReduce) media.push("(prefers-reduced-motion: no-preference)");
  for (let i = 0; i < registry.groupVariants.length; i++) {
    if (record.req2 & (1 << (GROUP_BIT0 + i))) {
      const [kind, names, lo, hi, state] = registry.groupVariants[i]!;
      const name = registry.groupNames.find((_, index) => names & (1 << index)) ?? "";
      const marker = (kind === 0 ? "group" : "peer") + (name ? "/" + name : "");
      prefix += ":where(." + escape(marker) + simple(lo, hi, state) + ")" + (kind === 0 ? " " : " ~ ");
    }
  }
  // window-inactive:: the Web host sets data-lapis-window-inactive on the root element while the window is blurred.
  if (record.req & STATE.windowInactive) prefix = ":where(:root[data-lapis-window-inactive]) " + prefix;
  if (record.phase === 2) suffix = "[data-ending]" + suffix;
  return { selector: prefix + selector + (suffix && ":where(" + suffix + ")"), media, container, dark, starting: record.phase === 1 };
}
// FNV-1a: atom class names come from their content, so they do not depend on the order files are transformed in.
const hash = (text: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
};
// line-height comes from text-* (font) and leading-*; leading wins in the native merge, so its rules follow at the same rank.
// The single-corner radii follow rounded-* at the same rank, as in Tailwind.
const PRIORITY: Record<string, number> = { leading: 1, borderT: 1, borderR: 1, borderB: 1, borderL: 1, radiusTL: 1, radiusTR: 1, radiusBR: 1, radiusBL: 1 };

/** What the Web writers read from a collection context (context.ts): the style registry and the class candidates. */
export interface WebContext {
  readonly reg: StyleRegistry;
  readonly cands: Iterable<string>;
  /** The class literals of the program: the words that were certainly written as classes. */
  readonly literals?: ReadonlyMap<string, number>;
}
/** One CSS rule of an atom. */
export interface AtomRule {
  phase: number;
  rank: number;
  priority: number;
  name: string;
  rule: string;
}
/** webAtoms's result: the run-time table (class → [key, atom, key, atom, …]) and the rules. */
export interface WebAtoms {
  table: Record<string, (string | number)[]>;
  rules: AtomRule[];
  // Conditional easings stay in the CSS cascade, including their sampled springs.
  easing: Record<string, number | "css">;
}

/**
 * Atomic classes: every class of the program is split into one atom per (variants, property, value). An atom has a conflict key
 * (the class's variant set + the property bit; the same key as the native merge's unit) and a content-derived class name. At run time
 * the classes of an element merge by key, later wins, so an element only carries non-conflicting atoms and cascade order between
 * same-key atoms never matters. `group` / `peer` markers stay literal class names (their selectors refer to them) and never conflict.
 * Returns the run-time table (class → [key, atom, key, atom, …]) and the CSS rules.
 */
export function webAtoms(context: WebContext): WebAtoms {
  const reg = context.reg;
  const tokens = [...context.cands].filter((token) => reg.isClass(token)).sort();
  // (a caller without literals: every candidate is taken as written)
  const written = new Set([...context.literals?.keys() ?? context.cands].flatMap((literal) => literal.split(/\s+/)));
  const keys = new Map<string, number>();
  const atoms = new Map<string, string>();
  const table: Record<string, (string | number)[]> = {};
  const rules: AtomRule[] = [];
  const easing: WebAtoms["easing"] = {};
  const keyOf = (key: string): number => {
    let id = keys.get(key);
    if (id === undefined) {
      id = keys.size;
      keys.set(key, id);
    }
    return id;
  };
  for (const token of tokens) {
    // `placeholder:<utility>` is the utility on the ::placeholder of the field (natively the host applies it, host/native/adapter.ts).
    const pseudo = token.startsWith("placeholder:") ? "::placeholder" : "";
    const records = reg.token(pseudo ? token.slice("placeholder:".length) : token, token);
    const entry: (string | number)[] = [];
    if (/^(group|peer)(\/[\w-]+)?$/.test(token)) {
      table[token] = [keyOf("marker:" + token), token];
      continue;
    }
    const variants = pseudo + conditionKey(records[0]!);
    const parts = new Map<string, { record: StyleRec; body: string }[]>();
    try {
      for (const record of records) {
        for (const bit of propertyBits(record.props)) {
          if (bit === "groups" || bit === "peers") continue;
          const body = declarations(onlyBit(record.props, bit), reg, token, record.refs);
          if (!body) continue;
          let list = parts.get(bit);
          if (list === undefined) {
            list = [];
            parts.set(bit, list);
          }
          list.push({ record, body });
        }
      }
    } catch (error) {
      // a candidate is any word of any string (an icon named "zoom-in"): only a written class that has no CSS is an error
      if (written.has(token)) throw error;
      continue;
    }
    for (const [bit, list] of parts) {
      const signature = pseudo + list.map(({ record, body }) => conditionKey(record) + "{" + body + "}").join("|");
      let name = "l" + hash(signature);
      while (atoms.has(name) && atoms.get(name) !== signature) name += "x";
      if (!atoms.has(name)) {
        atoms.set(name, signature);
        for (const { record, body } of list) {
          const c = condition(reg, record, "." + name);
          if (bit === "ease") {
            const unconditional = list.length === 1 && !(record.req || record.forbid || record.req2 || record.forbid2 ||
              record.reqContainer || record.forbidContainer || record.phase || record.stateEq);
            easing[name] = unconditional && record.props["ease"] === 6 ? record.props["ex1"] ?? 0 : "css";
          }
          let rule = c.selector + pseudo + "{" + body + "}";
          if (c.dark) rule = "@container style(--lapis-color-scheme: dark){" + rule + "}";
          if (c.container.length) rule = "@container " + c.container.join(" and ") + "{" + rule + "}";
          if (c.media.length) rule = "@media " + c.media.join(" and ") + "{" + rule + "}";
          if (c.starting) rule = "@starting-style{" + rule + "}";
          rules.push({ phase: record.phase ?? 0, rank: record.rank, priority: PRIORITY[bit] ?? 0, name, rule });
        }
      }
      entry.push(keyOf(variants + "|" + bit), name);
    }
    table[token] = entry;
  }
  return { table, rules, easing };
}
/** The custom properties through which the classes of one element compose. */
const OWN_PROPERTIES = ["duration", "spring-duration", "ease", "tx", "ty", "sx", "sy", "shadow", "ring-width", "ring-offset", "ring-color", "ring-offset-color"];
/** One deterministic atomic stylesheet for all class candidates seen by a context. */
export function cssModule(context: WebContext): string {
  const reg = context.reg;
  const { rules } = webAtoms(context);
  rules.sort((a, b) => a.phase - b.phase || a.rank - b.rank || a.priority - b.priority || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0));
  const light: string[] = [];
  const dark: string[] = [];
  for (const [name, value] of reg.scales.colors) {
    light.push("--color-" + name + ":" + color(value.light));
    if (value.dark !== undefined) dark.push("--color-" + name + ":" + color(value.dark));
  }
  const css = (value: ScaleValue): string => typeof value === "number" ? value + "px" : value.unit === "rem" ? value.px / 16 + "rem" : `calc(${value.px}px / var(--lapis-dpr, 1))`;
  const coarse = [...reg.scales.coarseSpacing].map(([name, value]) => escape("--spacing-" + name) + ":" + css(value));
  for (const [name, [size, line]] of reg.scales.coarseFontSize)
    coarse.push(escape("--fontSize-" + name) + ":" + css(size), escape("--lineHeight-" + name) + ":" + css(typeof size === "number" ? line : { ...size, px: line }));
  // Native sizes border boxes. Only the elements of Lapis, and in a layer: every unlayered rule of the page wins.
  // Custom properties inherit by default; these are parts of one element's own transition, transform and shadow.
  const text = "@layer lapis-base{:where([data-lapis]){box-sizing:border-box;border:0 solid #e5e7eb}}\n:where(*){" + OWN_PROPERTIES.map((name) => "--lapis-" + name + ":initial").join(";") + "}\n:where(input,textarea){caret-color:var(--color-caret)}\n:where(input,textarea)::selection{background-color:var(--color-selection)}\n:where(:focus-visible){outline-color:var(--color-ring)}\n" + rules.map((rule) => rule.rule).join("\n");
  const frames = [...ANIMATION_CSS.values()].filter((a) => text.includes("animation:" + a.name + " ")).map((a) => a.frames);
  // Both schemes are compiled; Theme.setColorScheme marks <html data-lapis-color-scheme> to override the media query.
  const lightVars = ":root{--lapis-color-scheme:light;" + light.join(";") + "}";
  const darkVars = "--lapis-color-scheme:dark;" + dark.join(";");
  // Resolved to px and not inherited: what the host reads is of the element itself.
  const touch = text.includes("--lapis-touch-min") ? "@property --lapis-touch-min{syntax:'<length>';inherits:false;initial-value:0px}\n" : "";
  return touch + lightVars + "\n" + "@media(prefers-color-scheme:dark){:root{" + darkVars + "}}\n" + lightVars.replace(":root", ":root[data-lapis-color-scheme=light]") + "\n" + ":root[data-lapis-color-scheme=dark]{" + darkVars + "}\n" + (coarse.length ? "@media (pointer:coarse){:root{" + coarse.join(";") + "}}\n" : "") + text + "\n" + frames.map((f) => f + "\n").join("");
}

/**
 * Why a class cannot be written as Web CSS (an error message), or undefined when it can. The macro asks this for every class literal so
 * that a native-only class (a theme animation, motion classes) fails with its position in the collection stage instead of at the end of
 * the CSS extraction.
 */
export function webDiagnostic(reg: StyleRegistry, token: string): string | undefined {
  try {
    for (const record of reg.token(token, token)) for (const bit of propertyBits(record.props)) declarations(onlyBit(record.props, bit), reg, token, record.refs);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return undefined;
}
