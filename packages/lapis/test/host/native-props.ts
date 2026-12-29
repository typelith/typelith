import { App, check } from '../fixtures/destructured.js';
import { renderNativeTest } from '../../src/testing.js';
import * as Host from '../../src/host/testing/probe.js';
import * as assert from './native-assert.js';

export function run(): void {
  const app = renderNativeTest(App, { width: 400, height: 300 });
  app.frame();
  const find = (id: string, n: number = app.root): number => {
    if (Host.kindOf(n) !== 4 && Host.getAttribute(n, 'id') === id) return n;
    for (let c = Host.firstChildOf(n); c !== 0; c = Host.nextSiblingOf(c)) { const found = find(id, c); if (found !== 0) return found; }
    return 0;
  };
  const text = (n: number): string => {
    if (Host.kindOf(n) === 4) return Host.textOf(n);
    let s = '';
    for (let c = Host.firstChildOf(n); c !== 0; c = Host.nextSiblingOf(c)) s += text(c);
    return s;
  };
  check(id => text(find(id)), () => Host.dispatch(Host.parentOf(find('price')), 0), (actual, expected) => assert.equal(actual, expected));
  app.dispose();
}
