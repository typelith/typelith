// Components that destructure their props, for both compilers: the Web transform (lapis-compiler/test/spec.test.mjs) and the native
// macro (test/host/native-suite.ts) run `check` on them.
import { View, Text, type Child, type TextProps } from '@lapisui/core';
import { effect, signal } from '@lapisui/core/signals';

const tone = signal<string | undefined>(undefined), total = signal(1), saved: string[] = [], seen: number[] = [];
let mounted = 0;
const none = (): void => { saved.push('none'); };
interface PriceProps { amount: number; tone?: string | undefined; onSave?: (() => void) | undefined; children?: Child }
function Price({ amount, tone: color = 'plain', onSave: save = none, children }: PriceProps) {
  mounted++;
  effect(() => { seen.push(amount); });
  const shown = () => { const now = { amount }; return [3].map(amount => amount + now.amount).join(); };
  return <View onClick={() => { save(); saved.push(String(amount)); }}><Text id="price">{amount}|{color}|{shown()}|{children}</Text></View>;
}
const Label = ({ id, ...rest }: TextProps & { id: string }) => <Text {...rest} id={id + '-label'} />;
function First(p: { amount: number }) {
  const { amount } = p;
  return <Text id="first">{amount}</Text>;
}
export const App = (): Child => [
  <Price amount={total.value} tone={tone.value}>{total.value * 10}</Price>,
  <Label id="rest" class={total.value > 1 ? 'flex' : 'hidden'}>{total.value}</Label>,
  <First amount={total.value} />,
];

/** Drives App: `text` reads the text of an element by its id, `click` clicks the price. */
export function check(text: (id: string) => string, click: () => void, equal: (actual: string, expected: string) => void): void {
  const all = (): string => [text('price'), text('rest-label'), text('first')].join(' ');
  equal(all(), '1|plain|4|10 1 1');
  total.value = 2;
  equal(all(), '2|plain|5|20 2 2');
  tone.value = 'red';
  equal(all(), '2|red|5|20 2 2');
  click();
  tone.value = undefined;
  total.value = 3;
  equal(all(), '3|plain|6|30 3 3');
  click();
  equal(saved.join(), 'none,2,none,3');
  equal(seen.join(), '1,2,3');
  equal(String(mounted), '1');
}
