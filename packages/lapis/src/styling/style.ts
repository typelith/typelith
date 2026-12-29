import { styleTable } from '../generated/style-table.js';
import { M_AUTO } from '../generated/style-fields.js';
import { parseFlex } from './style-value.js';
export type StyleProperty = keyof typeof styleTable;
/** Compositor properties take a MotionValue (bound on the compositor thread); layout properties do not, so binding one is a type error. */
type MotionBound<K> = K extends 'translateX' | 'translateY' | 'scale' | 'scaleX' | 'scaleY' | 'rotate' | 'opacity' ? import('../motion/values.js').MotionValue
  : K extends 'backgroundColor' | 'borderColor' ? import('../motion/values.js').MotionColor : never;
export type CSSProperties = { [K in keyof typeof styleTable]?: ((typeof styleTable)[K] extends {values:readonly (infer V)[]} ? V : string | number) | MotionBound<K> | undefined };
export type StyleValue = string | number | undefined;
export function styleValue(property: StyleProperty, value: StyleValue): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  const kind = styleTable[property].kind;
  if (kind === 'num' || kind === 'opacity' || kind === 'weight' || kind === 'flex' || kind === 'iter') return String(value);
  if (kind === 'angle') return value+'deg';
  if (kind === 'time') return value+'ms';
  if (kind === 'color') return '#'+(value>>>0).toString(16).padStart(8,'0');
  return value+'px';
}
/** Shorthands of the browser whose parts have styles of their own. */
const SHORTHANDS = [
  ['borderRadius', ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius']],
  ['borderWidth', ['borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth']],
] as const;
/** CSS 1–4 side or corner values. A slash outside a function starts the vertical radii. */
function borderParts(value: string): string[] {
  const horizontal: string[] = [], vertical: string[] = [];
  let list = horizontal, depth = 0, start = 0;
  for (let i = 0; i <= value.length; i++) {
    const c = value[i] ?? ' ';
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (depth !== 0 || (c !== '/' && c.trim() !== '')) continue;
    if (i > start) list.push(value.slice(start, i));
    if (c === '/') list = vertical;
    start = i + 1;
  }
  const four = (parts: string[]): string[] => {
    const a = parts[0] ?? '', b = parts[1] ?? a;
    return [a, b, parts[2] ?? a, parts[3] ?? b];
  };
  const x = four(horizontal);
  if (vertical.length === 0) return x;
  const y = four(vertical);
  return x.map((v, i) => v + ' ' + y[i]);
}
/** The CSS properties of `values`: the generated table's aliases expanded, preserving more-specific declarations. Never a shorthand beside
 *  its parts: a browser writes the parts with it, so removing one part would not bring back the value of the shorthand. */
export function webStyles(values: Readonly<Partial<Record<StyleProperty, StyleValue>>>): Record<string,string> {
  const expanded: Record<string,string> = {}, levels: Record<string,number> = {};
  for (const property of Object.keys(values) as StyleProperty[]) {
    const value = values[property]; if (value === undefined) continue;
    const entry = styleTable[property];
    if (property === 'transform') { expanded.transform = String(value); continue; }
    if (property === 'flex') {
      const flex = parseFlex(value); if (typeof flex === 'string') continue;
      const parts: [string, string][] = [['flexGrow', String(flex[0]![1])], ['flexShrink', String(flex[1]![1])], ['flexBasis', flex[2]![0] === M_AUTO ? 'auto' : '0%']];
      for (const [target, part] of parts) if ((levels[target] ?? -1) <= entry.level) { levels[target] = entry.level; expanded[target] = part; }
      continue;
    }
    for (const target of entry.properties) if ((levels[target]??-1)<=entry.level) {
      levels[target]=entry.level;expanded[target]=styleValue(property,value);
    }
  }
  // line-clamp: browsers clamp only a -webkit-box; 0 / 'none' is no clamp (same as the line-clamp-* classes).
  if (expanded.lineClamp !== undefined) {
    const n = expanded.lineClamp === 'none' ? 0 : Number(expanded.lineClamp);
    delete expanded.lineClamp;
    if (n > 0) { expanded.display = '-webkit-box'; expanded.WebkitBoxOrient = 'vertical'; expanded.WebkitLineClamp = String(n); expanded.overflow = 'hidden'; }
    else { expanded.WebkitLineClamp = 'unset'; }
  }
  for (const [name, parts] of SHORTHANDS) {
    const all = expanded[name];
    if (all === undefined) continue;
    delete expanded[name];
    const sides = borderParts(all);
    for (let i = 0; i < parts.length; i++) expanded[parts[i]!] ??= sides[i]!;
  }
  // overflow-anchor: end is native end pinning; CSS keeps auto anchoring (lists pin the end in TS).
  if (expanded.overflowAnchor === 'end') expanded.overflowAnchor = 'auto';
  const transforms: string[] = [];
  for (const key of ['translateX','translateY','rotate','scaleX','scaleY']) if (expanded[key] !== undefined) { transforms.push(key+'('+expanded[key]+')');delete expanded[key]; }
  if (transforms.length) expanded.transform=[expanded.transform,...transforms].filter((v): v is string => v !== undefined && v !== '').join(' ');
  if (expanded.shadowColor || expanded.shadowOffsetX || expanded.shadowOffsetY || expanded.shadowBlur || expanded.shadowSpread) {
    expanded.boxShadow=[expanded.shadowOffsetX??'0px',expanded.shadowOffsetY??'0px',expanded.shadowBlur??'0px',expanded.shadowSpread??'0px',expanded.shadowColor??'transparent'].join(' ');
  }
  if (expanded.ringWidth || expanded.ringOffsetWidth) {
    const offset=expanded.ringOffsetWidth??'0px';
    const ring='0 0 0 calc('+offset+' + '+(expanded.ringWidth??'0px')+') '+(expanded.ringColor??'currentColor');
    expanded.boxShadow=['0 0 0 '+offset+' '+(expanded.ringOffsetColor??'transparent'),ring,expanded.boxShadow].filter((v): v is string => v !== undefined && v !== '').join(', ');
  }
  for (const key of Object.keys(expanded)) if(key.startsWith('shadow')||key.startsWith('ring'))delete expanded[key];
  return expanded;
}
