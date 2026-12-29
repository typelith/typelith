// A word longer than its line breaks in a TextArea, as in a browser (`overflow-wrap: break-word`): a placeholder and what is typed.
import { TextArea, View, ref } from '../../src/index.js';
import { renderNativeTest } from '../../src/host/native/driver.js';
import type { TextAreaElement } from '../../src/dom/dom-types.js';

export function run(): void {
  const word = 'Pneumonoultramicroscopic', short = ref<TextAreaElement>(), hint = ref<TextAreaElement>(), typed = ref<TextAreaElement>();
  const style = { width: 60 };
  const app = renderNativeTest(() => View({ children: [
    TextArea({ ref: short, style, placeholder: 'a' }), TextArea({ ref: hint, style, placeholder: word }), TextArea({ ref: typed, style, autofocus: true }),
  ] }), { width: 200, height: 400 });
  const height = (area: TextAreaElement): number => area.getBoundingClientRect().height;
  app.frame();
  app.type(word);
  app.frame(); app.frame();
  const heights = [short.value!, hint.value!, typed.value!].map(height);
  app.dispose();
  if (!(heights[0]! > 0 && heights[1]! >= heights[0]! * 2 && heights[2] === heights[1])) throw new Error('heights: ' + heights.join(', '));
}
