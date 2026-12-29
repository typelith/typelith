import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadNative } from './load-native.mjs';
import { calls } from './native-double.mjs';
import { TRANSFORMS } from '../fixtures/transforms.mjs';

const { getNativeHost } = await loadNative();
const { backend } = await import('../../dist/host/native/values-native.js');
const { ensureStyleTable, NodeStyle } = await import('../../dist/styling/native-style.js');
const { M_CALC, M_PX, P_TEASE, P_TEASE_ARGS } = await import('../../dist/generated/style-fields.js');
const { nativeStyleTable } = await import('../../dist/generated/style-table.js');

test('native imports defer host creation and values use the same session', () => {
  assert.deepEqual(calls, []);
  assert.equal(backend.create(2, 0), 42);
  assert.equal(getNativeHost(), getNativeHost());
  assert.deepEqual(calls, [['host'], ['value', 2, 0]]);
});

const defaults = () => ensureStyleTable(nativeStyleTable.names, nativeStyleTable.spec, nativeStyleTable.enumNames, nativeStyleTable.enumCodes);

test('an invalid value leaves the one before it; calc keeps its coefficients', () => {
  defaults();
  const node = getNativeHost().createElement(1), style = new NodeStyle(), start = calls.length;
  assert.deepEqual(['calc(2px + 10%)', 'calc(3px + bad)', '5px'].map(value => style.set(node, 'width', value)), [true, false, true]);
  getNativeHost(); // flush the last pending style
  assert.deepEqual(calls.slice(start), [
    ['calc', 2, .1, 0, 0, 0],
    ['style', node, 0, M_CALC, 17],
    ['style', node, 0, M_PX, 5],
  ]);
});

/** What the macro accepts as a literal (lapis-compiler/test/lith-macro.test.mjs runs the same list) is what a variable may hold. */
test('a transform string: spaces, signs, rotateZ, and what is refused whole', () => {
  defaults();
  const written = value => {
    const node = getNativeHost().createElement(1), start = calls.length;
    const ok = new NodeStyle().set(node, 'transform', value); getNativeHost();
    return ok ? Object.fromEntries(calls.slice(start).filter(([kind]) => kind === 'style').map(([, , prop, mode, v]) => [prop, [mode, v]])) : null;
  };
  for (const [value, same] of TRANSFORMS) assert.deepEqual(written(value), same === null ? null : written(same), value);
  assert.equal(Object.keys(written('translateX(1px) rotate(2deg)')).length, 2);
});

test('every timing function and list the macros accept is applied at run time', () => {
  defaults();
  const node = getNativeHost().createElement(1);
  for (const [value, code, args] of [
    ['spring', 6, [.25, 0, 0, 0]], ['spring-gentle', 6, [.05, 0, 0, 0]], ['spring-snappy', 6, [.15, 0, 0, 0]],
    ['spring(0.3)', 6, [.3, 0, 0, 0]], ['spring()', 6, [0, 0, 0, 0]],
    ['cubic-bezier(0.4 0 0.2 1)', 5, [.4, 0, .2, 1]], ['cubic-bezier(0.4, 0, 0.2, 1)', 5, [.4, 0, .2, 1]], ['cubic-bezier(4e-1,0,.2,1)', 5, [.4, 0, .2, 1]],
  ]) {
    const start = calls.length;
    assert.equal(new NodeStyle().set(node, 'transitionTimingFunction', value), true, value);
    getNativeHost(); // flush the last pending style
    const written = new Map(calls.slice(start).map(([, , prop, , v]) => [prop, v]));
    assert.equal(written.get(P_TEASE), code, value);
    args.forEach((x, k) => assert.ok(Math.abs(written.get(P_TEASE_ARGS + k) - x) < 1e-9, `${value} ${k}`));
  }
  const start = calls.length;
  assert.equal(new NodeStyle().set(node, 'width', 'calc(2px\t+ 10%)'), true);
  getNativeHost();
  assert.deepEqual(calls[start], ['calc', 2, .1, 0, 0, 0]);
  for (const value of ['cubic-bezier(0.4 0 0.2)', 'cubic-bezier(2 0 0 1)', 'spring(1)', 'spring(x)', 'steps(4)']) {
    assert.equal(new NodeStyle().set(node, 'transitionTimingFunction', value), false, value);
  }
});
