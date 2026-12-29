import { Input } from '../../src/index.js';
import { renderNativeTest } from '../../src/host/native/driver.js';

export function run(): void {
  let value = '';
  const keys: string[] = [];
  const app = renderNativeTest(() => Input({
    autofocus: true,
    onKeyDown: event => keys.push(event.key),
    onInput: event => { value = event.currentTarget.value; },
  }));
  app.frame();
  const text = '江👩‍💻é𠮷';
  app.type(text);
  app.frame();
  app.dispose();
  if (keys.join('|') !== '江|👩|‍|💻|e|́|𠮷') throw new Error('key sequence: ' + JSON.stringify(keys));
  if (value !== text) throw new Error('input: ' + value);
}
