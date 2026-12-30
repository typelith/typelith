// Text editing attributes and events of <Input> / <TextArea> pass through the macro; unknown attributes still error.
import test from 'node:test';import assert from 'node:assert/strict';
import { jsxDiagnostics, webComponent } from "./support/jsx.mjs";
import { Input, TextArea } from "../../lapis/dist/index.js";
import { charset, mask } from "../../lapis/dist/text-input/filters.js";
const head="import { View, Text, Input, TextArea } from '@lapisui/core';\nimport { charset, mask } from '@lapisui/core';\n";
const props=['defaultValue="a"','inputMode="numeric"','enterKeyHint="done"','autoComplete="one-time-code"','autoCapitalize="none"','autoCorrect={false}','spellCheck={false}','passwordRules="minlength: 8;"',"filter={[charset('digits'), mask('###')]}",'onBeforeInput={e=>e.inputType}','onCompositionStart={e=>e.data}','onCompositionUpdate={e=>e.data}','onCompositionEnd={e=>e.data}','onSelectionChange={()=>0}','onCopy={()=>0}','onCut={()=>0}','onPaste={()=>0}','maxLength={6}'];
test('Input and TextArea accept the editing props and pass them through', async () => {
  const bodies = ['Input', 'TextArea'].map(tag => `<${tag} ${props.join(' ')}/>`);
  assert.deepEqual(jsxDiagnostics(head + `const fields = [${bodies.join(',')}, <Input type="tel"/>];`), []);
  for (const body of bodies) {
    const field = await webComponent(`export default (Input, TextArea, charset, mask) => ${body}`);
    const result = field(Input, TextArea, charset, mask).materialize();
    assert.equal(result.kind, body.startsWith('<Input') ? 'input' : 'textarea');
    assert.deepEqual(Object.keys(result.props), props.map(p => p.slice(0, p.indexOf('='))));
    assert.deepEqual(result.props.filter, [charset('digits'), mask('###')]);
    assert.equal(result.props.onBeforeInput({ inputType: 'insertText' }), 'insertText');
  }
  const tel = await webComponent('export default Input => <Input type="tel"/>');
  assert.equal(tel(Input).materialize().props.type, 'tel');
  const spread = await webComponent('export default (Input, props) => <Input {...props}/>');
  const values = { filter: [charset('digits')], defaultValue: '1', onBeforeInput() {}, onCompositionEnd() {} };
  const reads = [];
  const getters = Object.fromEntries(Object.keys(values).map(key =>
    [key, { enumerable: true, get() { reads.push(key); return values[key]; } }]));
  assert.deepEqual(spread(Input, Object.defineProperties({}, getters)).materialize().props, values);
  assert.deepEqual(reads, Object.keys(values));
});

test('unknown props and TextArea type are still rejected', () => {
  const errors = jsxDiagnostics(head + 'const fields = [<Input bogus="x"/>, <TextArea type="text"/>, <View filter={[]}/>];');
  assert.equal(errors.length, 3);
  assert.match(errors[0], /Property 'bogus' does not exist on type 'InputProps'/);
  assert.match(errors[1], /Property 'type' does not exist on type 'TextAreaProps'/);
  assert.match(errors[2], /Property 'filter' does not exist on type 'BaseProps<ViewElement>'/);
});
