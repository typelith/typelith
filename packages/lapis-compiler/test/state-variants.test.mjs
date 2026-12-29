// @lith-internals
// Design-language plan S6: `window-inactive:` is an environment bit like `dark:`; `data-[state=X]` compares a value id (S6.2 (b))
// and takes no state-word bit, so a program can name any number of data-state values next to its 20 bit predicates.
import test from 'node:test';
import assert from 'node:assert/strict';
import { webAtoms } from '../dist/lapis-compiler/src/css.js';
import { StyleRegistry, UiStyleError, STATE, ATTR_BIT0, MAX_ATTR_VARIANTS, GROUP_BIT0, conditionKey } from '../dist/lapis-compiler/src/style.js';

const rec = (reg, cls) => reg.token(cls, cls)[0];
const css = (reg, cands) => webAtoms({ reg, cands }).rules.map((r) => r.rule).join('\n');

test('window-inactive: is an environment bit next to dark: and stacks with other variants', () => {
  const reg = new StyleRegistry();
  const r = rec(reg, 'window-inactive:bg-red-500');
  assert.equal(r.req, STATE.windowInactive);
  assert.equal(STATE.windowInactive, 1 << 11);
  assert.equal(ATTR_BIT0, 12);
  const stacked = rec(reg, 'window-inactive:data-[state=checked]:bg-blue-500');
  assert.equal(stacked.req, STATE.windowInactive);
  assert.equal(stacked.stateEq, 1);
  assert.ok(rec(reg, 'dark:window-inactive:p-1').rank > rec(reg, 'dark:p-1').rank);
  assert.ok(rec(reg, 'window-inactive:p-1').rank < rec(reg, 'sm:p-1').rank);
  // an environment bit is not a node state: group-window-inactive: does not exist
  assert.throws(() => reg.token('group-window-inactive:p-1', 'x'), UiStyleError);
  const text = css(reg, ['window-inactive:bg-red-500', 'window-inactive:data-[state=checked]:bg-blue-500']);
  assert.match(text, /:where\(:root\[data-lapis-window-inactive\]\) \.[^{]+\{background-color/);
  assert.match(text, /:where\(:root\[data-lapis-window-inactive\]\) \.[^{\[]+:where\(\[data-state="checked"\]\)\{/);
});

test('data-[state=X] compares by value: no bit, any number of values, records keyed by the value', () => {
  const reg = new StyleRegistry();
  for (let i = 0; i < 64; i++) {
    const r = rec(reg, `data-[state=s${i}]:p-1`);
    assert.deepEqual([r.req, r.forbid, r.stateEq], [0, 0, i + 1]);
  }
  assert.equal(reg.attrVariants.length, 0);
  assert.equal(reg.stateValues.length, 64);
  // the same value is the same id; presence (data-[state]) stays a bit predicate
  assert.equal(rec(reg, 'data-[state=s3]:p-2').stateEq, 4);
  assert.equal(rec(reg, 'data-[state]:p-1').req, 1 << ATTR_BIT0);
  assert.notEqual(conditionKey(rec(reg, 'data-[state=s1]:p-1')), conditionKey(rec(reg, 'data-[state=s2]:p-1')));
  assert.throws(() => reg.token('data-[state=a]:data-[state=b]:p-1', 'x'), /contradictory/);
  const values = reg.stateValues.length;
  // 20 bit predicates still fit beside the values (bits 12–31), the 21st is reported
  for (let i = 1; i < MAX_ATTR_VARIANTS; i++) rec(reg, `data-[k${i}]:p-1`);
  assert.equal(reg.attrVariants.length, MAX_ATTR_VARIANTS);
  assert.throws(() => reg.token('data-[overflow]:p-1', 'x'), /more than 20/);
  assert.equal(rec(reg, 'data-[state=fresh]:p-1').stateEq, values + 1);
});

test('the table is -8 with a ninth condition only when a record names a data-state value', () => {
  const plain = new StyleRegistry();
  plain.styleOf('p-1 hover:p-2 aria-checked:p-3');
  assert.notEqual(plain.table()[0], -8);
  const stated = new StyleRegistry();
  stated.styleOf('p-1 data-[state=open]:p-2');
  const t = stated.table();
  assert.equal(t[0], -8);
  assert.deepEqual(stated.stateValues, ['open']);
});

test('group-data-[state=X] / peer-data-[state=X]: a five-number group predicate, -5 table, Web selector on the marker', () => {
  const reg = new StyleRegistry();
  const g = rec(reg, 'group-data-[state=open]:p-1');
  assert.equal(g.req2, 1 << GROUP_BIT0);
  assert.equal(g.stateEq ?? 0, 0);
  const p = rec(reg, 'peer-hover:p-1');
  assert.equal(p.req2, 1 << (GROUP_BIT0 + 1));
  assert.deepEqual(reg.groupVariants, [[0, 1, 0, 0, 1], [1, 1, STATE.hover, 0, 0]]);
  assert.deepEqual(reg.groupTable(), [-5, 0, 1, 0, 0, 1, 1, 1, STATE.hover, 0, 0]);
  const only = new StyleRegistry();
  rec(only, 'group-hover:p-1');
  assert.deepEqual(only.groupTable(), [0, 1, STATE.hover, 0], 'without data-state values the four-number form is unchanged');
  assert.match(css(reg, ['group-data-[state=open]:p-1']), /:where\(\.group\[data-state="open"\]\) \.[^{]+\{padding/);
});
