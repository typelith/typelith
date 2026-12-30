import test from 'node:test';
import assert from 'node:assert/strict';
import { Text, Link } from '../../lapis/dist/index.js';
import { jsxDiagnostics, webComponent } from './support/jsx.mjs';

const head = 'import { Text, Link } from "@lapisui/core";\n';
test('Link compiles to the built-in link element with href, disabled and onClick', async () => {
  const body = '<Text>see <Link href="/docs" disabled={false} class="underline" onClick={e=>e.preventDefault()}>docs</Link></Text>';
  assert.deepEqual(jsxDiagnostics(head + 'const A = () => ' + body), []);
  const view = await webComponent('export default (Text, Link) => ' + body);
  const [prefix, child] = view(Text, Link).materialize().props.children;
  assert.equal(prefix, 'see ');
  const { kind, props } = child.materialize();
  assert.equal(kind, 'link');
  assert.equal(props.href, '/docs');
  assert.equal(props.disabled, false);
  assert.equal(props.class, 'underline');
  assert.equal(props.children, 'docs');
  let prevented = false;
  props.onClick({ preventDefault() { prevented = true; } });
  assert.ok(prevented);
});

test('Link rejects attributes it does not have', () => {
  const errors = jsxDiagnostics(head + 'const A = () => <Link src="x">a</Link>;');
  assert.equal(errors.length, 1);
  assert.match(errors[0], /Property 'src' does not exist on type 'LinkProps'/);
});
