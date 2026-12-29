import test from 'node:test';
import assert from 'node:assert/strict';
import {Input} from '../../dist/index.js';
import {renderTest} from '../../dist/testing.js';
import {WebFieldFilters, filterBeforeInput} from '../../dist/host/web/web-input.js';
import {charset, mask, maxLength, encodeFilters} from '../../dist/text-input/filters.js';

test('masked deletes preserve whole emoji clusters in both directions', () => {
  for (const cluster of ['👨‍👩‍👧‍👦', '👍🏽']) {
    const value = 'a' + cluster + 'b';
    for (const [at, direction] of [[1, 'Forward'], [value.length - 1, 'Backward']]) {
      assert.deepEqual(filterBeforeInput([mask('**')], value, at, at, 'deleteContent' + direction, null, false), {kind: 'pass'});
    }
  }
});

test('reconversion validates the replacement before the initial caret, even without event data', () => {
  for (const data of ['３x', '', undefined]) {
    const events = {};
    const field = {
      value: '1234', selectionStart: 3, selectionEnd: 3,
      addEventListener(name, fn) { events[name] = fn; },
      setRangeText(s, a, b) { this.value = this.value.slice(0, a) + s + this.value.slice(b); },
      setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
    };
    new WebFieldFilters().set(field, encodeFilters([charset('digits')]));
    events.compositionstart({});
    field.value = '1３x4';
    events.compositionend({data});
    assert.equal(field.value, '134');
    assert.equal(field.selectionEnd, 2);
  }
});

test('forward reconversion validates complete changed graphemes and leaves history to the browser', () => {
  const events = {};
  const field = {
    value: 'a👍🏽東京b', selectionStart: 1, selectionEnd: 1,
    addEventListener(name, fn) { events[name] = fn; },
    setRangeText(s, a, b) { this.value = this.value.slice(0, a) + s + this.value.slice(b); },
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
  };
  new WebFieldFilters().set(field, encodeFilters([maxLength(7)]));
  events.compositionstart({});
  field.value = 'a👍🏻東京b';
  events.compositionend({data: ''});
  assert.equal(field.value, 'a👍🏽東京b');
  assert.equal(field.selectionEnd, 1);
  for (const inputType of ['historyUndo', 'historyRedo']) {
    events.beforeinput({inputType, preventDefault() { assert.fail(inputType); }});
  }
});

/** One composition as a browser reports it: it replaces the selection of `field`, whose value is final before compositionend. */
function composed(filter, value, [from, to], data) {
  const events = {};
  const field = {
    value, selectionStart: from, selectionEnd: to,
    addEventListener(name, fn) { events[name] = fn; },
    setRangeText(s, a, b) { this.value = this.value.slice(0, a) + s + this.value.slice(b); },
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
  };
  new WebFieldFilters().set(field, encodeFilters(filter));
  events.compositionstart({});
  field.value = value.slice(0, from) + data + value.slice(to);
  field.selectionStart = field.selectionEnd = from + data.length;
  events.compositionend({ data });
  return field.selectionStart === field.selectionEnd ? [field.value, field.selectionEnd] : [field.value, field.selectionStart, field.selectionEnd];
}

test('a masked field keeps the text a composition commits when the mask accepts it', () => {
  const digits = [mask('###')], phone = [mask('###-####')];
  assert.deepEqual(composed(digits, '', [0, 0], '1'), ['1', 1]);
  assert.deepEqual(composed(digits, '', [0, 0], '１２'), ['12', 2]);
  assert.deepEqual(composed(digits, '1', [1, 1], '2'), ['12', 2]);
  assert.deepEqual(composed(digits, '1', [1, 1], '你'), ['1', 1]);
  assert.deepEqual(composed(digits, '123', [3, 3], '4'), ['123', 3]);
  assert.deepEqual(composed(phone, '123', [3, 3], '4'), ['123-4', 5]);
  assert.deepEqual(composed(phone, '123-4', [4, 5], '56'), ['123-56', 6]);
  assert.deepEqual(composed(digits, '123', [1, 2], '9'), ['193', 2]);
  assert.deepEqual(composed(digits, '123', [1, 2], '2'), ['123', 2]);
  assert.deepEqual(composed(digits, '123', [1, 2], '２'), ['123', 2]);
});

test('a digit over the same digit is taken: the caret goes past it, and the next digit does not replace it', () => {
  for (const enter of [box => box.type('2'), box => box.type('２'), box => box.ime().compose('n').commit('2'), box => box.ime().compose('n').commit('２')]) {
    const t = renderTest(() => Input({ defaultValue: '123', filter: [mask('###')] })), box = t.find('input');
    box.focus(); box.select(1, 2); enter(box);
    assert.deepEqual([box.element.value, box.element.selectionStart, box.element.selectionEnd], ['123', 2, 2], String(enter));
    box.type('9');
    assert.equal(box.element.value, '129', String(enter));
    t.dispose();
  }
});

test('a commit the filters take nothing of leaves the text and the selection as before the composition', () => {
  for (const [filter, value, [from, to], data] of [[mask('###'), '123', [1, 2], '你'], [charset('digits'), '123', [0, 3], 'x'], [charset('digits'), '123', [1, 1], 'x']]) {
    const expected = from === to ? [value, to] : [value, from, to];
    assert.deepEqual(composed([filter], value, [from, to], data), expected, data);
    const t = renderTest(() => Input({ defaultValue: value, filter: [filter] })), box = t.find('input');
    box.focus(); box.select(from, to); box.ime().compose('n').commit(data);
    const { selectionStart, selectionEnd } = box.element;
    assert.deepEqual([box.element.value, selectionStart, selectionEnd], [value, from, to], data);
    t.dispose();
  }
});

test('the test host commits through a mask as an insertion into the text before the composition', () => {
  const t = renderTest(() => Input({ defaultValue: '123-4', filter: [mask('###-####')] })), box = t.find('input');
  box.focus(); box.select(1, 1); box.ime().compose('jiu').commit('9');
  assert.deepEqual([box.element.value, box.element.selectionStart], ['192-34', 2]);
  t.dispose();
});
